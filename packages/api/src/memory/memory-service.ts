import {
  createMemoryRecord,
  hashMemoryId,
  mintMemoryRecordId,
  MEMORY_RULE_PREFIX,
  memoryFingerprint,
  planMemoryInjection,
  renderMemoryInjection,
  selectRecallMemories,
  MEMORY_BASELINE_MAX_CHARS,
  MEMORY_RECALL_MAX_CHARS,
  MEMORY_RECALL_DEFAULT_LIMIT,
  MEMORY_RECALL_MAX_LIMIT,
  type MemoryKind,
  type MemoryRecord,
  type MemoryStatus,
  type MemoryStore,
  type MemoryExtractionCandidate,
} from '@provon/memory';

/** Active rows scanned for per-turn lexical recall; the store caps pages at 500. */
const RECALL_CANDIDATE_LIMIT = 500;

export interface ApplyMemoryCandidate {
  ruleId: string;
  candidate: MemoryExtractionCandidate;
  now: number;
  /**
   * Anchored file-sync entry: update this stable row id when present instead
   * of upserting purely by fingerprint.
   */
  memoryId?: string;
}

export interface ApplyMemoryResult {
  created: number;
  updated: number;
  records: MemoryRecord[];
  /** Fingerprints skipped because a project deletion tombstone forbids revival. */
  tombstonedFingerprints: string[];
  /** Fingerprints whose statement is already owned by a different row. */
  conflictedFingerprints: string[];
}

export interface FileSyncEntryInput {
  kind: MemoryKind;
  content: string;
  title?: string | null;
  topics?: string[];
  confidence?: number;
  /** Optional provenance reference (for example `provon:<memoryId>`). */
  source?: string | null;
  /** Stable server row id for an anchored file edit. */
  id?: string | null;
}

/** A content edit would collide with a different memory's fingerprint. */
export class MemoryConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryConflictError';
  }
}

/**
 * Memory use-case ring: turns validated extractor candidates into durable
 * project memories with idempotent fingerprint dedup and merge policy. It
 * depends only on the neutral {@link MemoryStore} port.
 *
 * One row is the unique current statement for a `(project, fingerprint)`
 * natural key. Re-observing the same statement merges into the existing row,
 * so materialization replays and repeated conversations never produce
 * primary-key collisions.
 */
export class MemoryService {
  constructor(private readonly store: MemoryStore) {}

  list(projectId: string, filter?: Parameters<MemoryStore['listMemories']>[1]) {
    return this.store.listMemories(projectId, filter);
  }

  search(projectId: string, filter: Parameters<MemoryStore['searchMemories']>[1]) {
    return this.store.searchMemories(projectId, filter);
  }

  get(projectId: string, memoryId: string) {
    return this.store.getMemory(projectId, memoryId);
  }

  async forget(projectId: string, memoryId: string): Promise<boolean> {
    return this.store.deleteMemory(projectId, memoryId);
  }

  async revise(
    projectId: string,
    memoryId: string,
    patch: { content?: string; title?: string | null; status?: MemoryStatus },
    now: number,
  ): Promise<MemoryRecord | null> {
    const current = await this.store.getMemory(projectId, memoryId);
    if (!current) return null;

    const nextContent = patch.content ?? current.content;
    // Keep the dedup anchor aligned with the edited statement so a future
    // extraction of the corrected wording merges into this row instead of
    // duplicating it. The stable id never changes.
    const fingerprint =
      patch.content !== undefined ? memoryFingerprint(current.kind, nextContent) : undefined;
    if (fingerprint && fingerprint !== current.fingerprint) {
      const occupant = await this.store.findByFingerprint(projectId, fingerprint);
      if (occupant && occupant.id !== memoryId) {
        throw new MemoryConflictError('Another memory already holds this statement.');
      }
    }

    return this.store.updateMemory(projectId, memoryId, {
      ...patch,
      ...(fingerprint ? { fingerprint } : {}),
      updatedAt: now,
    });
  }

  /**
   * Builds the bounded context block used by automatic injection. Two layers
   * share the canonical renderer and the same pure selection vocabulary:
   * - `baseline`: the stable, high-value core for a session start (confidence
   *   ordered, baseline budget). The server counterpart of the dsh frozen
   *   MEMORY.md snapshot.
   * - `recall` (default): a lean, query-ranked per-turn block. Ranking runs the
   *   shared lexical scorer over a bounded active pool, and fingerprints already
   *   present in the baseline are excluded so the two blocks never repeat a
   *   memory. Recall without a query is empty: a query-less turn has no recall
   *   signal and the baseline already carries the stable core.
   */
  async injectionContext(
    projectId: string,
    input: { query?: string; limit?: number; layer?: 'baseline' | 'recall' },
  ): Promise<{ memories: MemoryRecord[]; text: string | null }> {
    if (input.layer === 'baseline') {
      const memories = await this.store.searchMemories(projectId, {
        limit: Math.min(input.limit ?? 40, 100),
        sort: 'confidence',
      });
      if (memories.length === 0) return { memories: [], text: null };
      const plan = planMemoryInjection(toInjectionEntries(memories), {
        maxChars: MEMORY_BASELINE_MAX_CHARS,
      });
      const included = new Set(plan.included.map((entry) => entry.fingerprint));
      return {
        memories: memories.filter((memory) => included.has(memory.fingerprint)),
        text: plan.text,
      };
    }

    const query = input.query?.trim();
    if (!query) return { memories: [], text: null };

    const baseline = await this.store.searchMemories(projectId, {
      limit: 40,
      sort: 'confidence',
    });
    const baselinePlan = planMemoryInjection(toInjectionEntries(baseline), {
      maxChars: MEMORY_BASELINE_MAX_CHARS,
    });
    const baselineFingerprints = new Set(
      baselinePlan.included
        .map((entry) => entry.fingerprint)
        .filter((fingerprint): fingerprint is string => Boolean(fingerprint)),
    );

    // Lexical ranking is in-process and deterministic; bound the candidate pool
    // to the most recently updated rows rather than scanning all history.
    const pool = await this.store.listMemories(projectId, {
      limit: RECALL_CANDIDATE_LIMIT,
      status: 'active',
    });
    const limit = Math.min(input.limit ?? MEMORY_RECALL_DEFAULT_LIMIT, MEMORY_RECALL_MAX_LIMIT);
    const memories = selectRecallMemories(pool, query, {
      limit,
      excludeFingerprints: baselineFingerprints,
    });
    if (memories.length === 0) return { memories: [], text: null };
    const text = renderMemoryInjection(toInjectionEntries(memories), {
      maxChars: MEMORY_RECALL_MAX_CHARS,
    });
    return { memories, text };
  }

  /**
   * Upsert statements authored in a local MEMORY.md into the shared store.
   *
   * The local file is a trusted authoring surface (the user/agent wrote it in
   * their workspace), so this path does not re-run extractor grounding; it still
   * records a provenance citation pointing at the file. Fingerprint dedup and
   * reactivation are reused from {@link applyCandidates}, making sync idempotent.
   */
  async syncFromFile(
    projectId: string,
    entries: readonly FileSyncEntryInput[],
    now: number = Date.now(),
  ): Promise<ApplyMemoryResult> {
    if (entries.length === 0) {
      return {
        created: 0,
        updated: 0,
        records: [],
        tombstonedFingerprints: [],
        conflictedFingerprints: [],
      };
    }
    const ruleId = hashMemoryId(MEMORY_RULE_PREFIX, [projectId, 'file-sync']);
    return this.applyCandidates(
      projectId,
      entries.map((entry) => ({
        ruleId,
        now,
        ...(entry.id ? { memoryId: entry.id } : {}),
        candidate: {
          kind: entry.kind,
          content: entry.content,
          title: entry.title ?? null,
          topics: entry.topics ?? [],
          confidence: entry.confidence ?? 0.9,
          citations: [
            {
              conversationId: 'local:MEMORY.md',
              evidenceRef: entry.source?.trim() || 'MEMORY.md',
              excerpt: entry.content.slice(0, 200),
            },
          ],
        } satisfies MemoryExtractionCandidate,
      })),
    );
  }

  async applyCandidates(
    projectId: string,
    items: readonly ApplyMemoryCandidate[],
  ): Promise<ApplyMemoryResult> {
    const result: ApplyMemoryResult = {
      created: 0,
      updated: 0,
      records: [],
      tombstonedFingerprints: [],
      conflictedFingerprints: [],
    };
    // A globally deleted statement is never revived by either file sync or
    // extraction. Resolve the tombstone set once for the whole batch.
    const fingerprints = items.map((item) =>
      memoryFingerprint(item.candidate.kind, item.candidate.content),
    );
    const tombstoned = new Set(
      await this.store.findTombstonedFingerprints(projectId, fingerprints),
    );

    for (const [index, item] of items.entries()) {
      const { candidate } = item;
      const fingerprint = fingerprints[index]!;
      if (tombstoned.has(fingerprint)) {
        result.tombstonedFingerprints.push(fingerprint);
        continue;
      }

      // Anchored file edits target a stable row id; extraction and new file
      // statements resolve by the natural fingerprint key.
      const rowById = item.memoryId ? await this.store.getMemory(projectId, item.memoryId) : null;
      const rowByFingerprint = await this.store.findByFingerprint(projectId, fingerprint);
      if (rowById && rowByFingerprint && rowById.id !== rowByFingerprint.id) {
        // The new wording is already owned by another row: converge without
        // raising a unique-constraint error or creating a duplicate.
        result.conflictedFingerprints.push(fingerprint);
        result.records.push(rowByFingerprint);
        continue;
      }
      const existing = rowById ?? rowByFingerprint;

      if (existing) {
        const mergedCitations = mergeCitations(existing.citations, candidate.citations);
        const updated = await this.store.updateMemory(projectId, existing.id, {
          // The file section / extractor classification is part of the
          // statement identity; moving a bullet between kind sections changes
          // both kind and the kind-scoped fingerprint together.
          kind: candidate.kind,
          content: candidate.content,
          title: candidate.title ?? undefined,
          topics: candidate.topics,
          citations: mergedCitations,
          confidence: Math.max(existing.confidence, candidate.confidence),
          // A content edit moves the natural fingerprint with the statement.
          ...(existing.fingerprint !== fingerprint ? { fingerprint } : {}),
          updatedAt: item.now,
        });
        if (updated) {
          result.updated += 1;
          result.records.push(updated);
        }
        continue;
      }

      const record = createMemoryRecord({
        projectId,
        ruleId: item.ruleId,
        kind: candidate.kind,
        content: candidate.content,
        ...(candidate.title ? { title: candidate.title } : {}),
        topics: candidate.topics,
        confidence: candidate.confidence,
        fingerprint,
        citations: candidate.citations,
        now: item.now,
      });
      record.id = mintMemoryRecordId();
      try {
        const inserted = await this.store.insertMemory(record);
        result.created += 1;
        result.records.push(inserted);
      } catch (error) {
        // Concurrent extraction of the same fingerprint (overlapping materialization
        // leases) can lose the insert race against the unique key. Re-read and
        // merge instead of aborting the whole conversation batch.
        const raced = await this.store.findByFingerprint(projectId, fingerprint);
        if (!raced) throw error;
        const mergedCitations = mergeCitations(raced.citations, candidate.citations);
        const updated = await this.store.updateMemory(projectId, raced.id, {
          content: candidate.content,
          title: candidate.title ?? undefined,
          topics: candidate.topics,
          citations: mergedCitations,
          confidence: Math.max(raced.confidence, candidate.confidence),
          updatedAt: item.now,
        });
        if (updated) {
          result.updated += 1;
          result.records.push(updated);
        }
      }
    }
    return result;
  }
}

function toInjectionEntries(memories: readonly MemoryRecord[]) {
  return memories.map((record) => ({
    kind: record.kind,
    content: record.content,
    title: record.title,
    fingerprint: record.fingerprint,
  }));
}

function mergeCitations(
  existing: MemoryRecord['citations'],
  incoming: MemoryRecord['citations'],
): MemoryRecord['citations'] {
  const seen = new Set<string>();
  const merged: MemoryRecord['citations'] = [];
  for (const citation of [...existing, ...incoming]) {
    const key = `${citation.conversationId}:${citation.evidenceRef ?? citation.excerpt ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(citation);
    if (merged.length >= 8) break;
  }
  return merged;
}
