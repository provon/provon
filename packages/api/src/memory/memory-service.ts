import {
  createMemoryRecord,
  MEMORY_CITATION_MAX_COUNT,
  MEMORY_INJECTION_MAX_CHARS,
  memoryFingerprint,
  mergeMemoryCitations,
  mintMemoryRecordId,
  normalizeMemoryContent,
  normalizeMemoryTopics,
  planMemoryInjection,
  validateMemoryContent,
  type MemoryCitation,
  type MemoryExtractionCandidate,
  type MemoryKind,
  type MemoryListFilter,
  type MemoryRecord,
  type MemoryStatus,
  type MemoryStore,
} from '@provon/memory';

const CONTEXT_DEFAULT_LIMIT = 40;
const CONTEXT_MAX_LIMIT = 100;

export interface ApplyMemoryCandidate {
  candidate: MemoryExtractionCandidate;
  now: number;
}

export interface ApplyMemoryResult {
  created: number;
  updated: number;
  records: MemoryRecord[];
}

export interface MemoryCreateInput {
  kind: MemoryKind;
  content: string;
  title?: string | null;
  pinned?: boolean;
  topics?: readonly string[];
  citations?: readonly MemoryCitation[];
}

export interface MemoryReviseInput {
  kind?: MemoryKind;
  content?: string;
  title?: string | null;
  topics?: readonly string[];
  status?: MemoryStatus;
  pinned?: boolean;
  citations?: readonly MemoryCitation[];
}

/** A content edit would collide with a different memory's fingerprint. */
export class MemoryConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryConflictError';
  }
}

/**
 * Memory use-case ring: one shared project memory library for the whole team.
 *
 * One row is the unique current statement for a `(project, fingerprint)`
 * natural key. People add, edit, archive and delete memories through the API;
 * automatic extraction upserts candidates through {@link applyCandidates},
 * merging citations into the existing row and never reviving an archived one.
 */
export class MemoryService {
  constructor(private readonly store: MemoryStore) {}

  list(projectId: string, filter?: MemoryListFilter) {
    return this.store.listMemories(projectId, filter);
  }

  get(projectId: string, memoryId: string) {
    return this.store.getMemory(projectId, memoryId);
  }

  /**
   * Explicitly add a memory to the shared library. Adding the exact statement
   * that already exists returns that row; an archived row is reactivated.
   */
  async create(
    projectId: string,
    input: MemoryCreateInput,
    now: number = Date.now(),
  ): Promise<MemoryRecord> {
    const content = normalizeMemoryContent(input.content);
    const fingerprint = memoryFingerprint(input.kind, content);
    const existing = await this.store.findByFingerprint(projectId, fingerprint);
    if (existing) {
      if (existing.status === 'active') {
        if (input.pinned === undefined || input.pinned === existing.pinned) return existing;
        const pinned = await this.store.updateMemory(projectId, existing.id, {
          pinned: input.pinned,
          updatedAt: now,
        });
        return pinned ?? existing;
      }
      const restored = await this.store.updateMemory(projectId, existing.id, {
        status: 'active',
        ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
        updatedAt: now,
      });
      return restored ?? existing;
    }

    const title = input.title?.trim();
    const record = createMemoryRecord({
      projectId,
      kind: input.kind,
      content,
      ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
      ...(title ? { title } : {}),
      topics: normalizeMemoryTopics(input.topics),
      fingerprint,
      citations: (input.citations ?? []).slice(0, MEMORY_CITATION_MAX_COUNT),
      now,
    });
    record.id = mintMemoryRecordId();
    return this.store.insertMemory(record);
  }

  async revise(
    projectId: string,
    memoryId: string,
    patch: MemoryReviseInput,
    now: number = Date.now(),
  ): Promise<MemoryRecord | null> {
    const current = await this.store.getMemory(projectId, memoryId);
    if (!current) return null;

    const kind = patch.kind ?? current.kind;
    const content =
      patch.content !== undefined ? normalizeMemoryContent(patch.content) : current.content;
    let fingerprint: string | undefined;
    if (kind !== current.kind || content !== current.content) {
      fingerprint = memoryFingerprint(kind, content);
      if (fingerprint !== current.fingerprint) {
        const occupant = await this.store.findByFingerprint(projectId, fingerprint);
        if (occupant && occupant.id !== memoryId) {
          throw new MemoryConflictError('Another memory already holds this statement.');
        }
      }
    }
    const title = patch.title !== undefined ? patch.title : current.title;
    const topics =
      patch.topics !== undefined ? normalizeMemoryTopics(patch.topics) : current.topics;
    const citations =
      patch.citations !== undefined
        ? patch.citations.slice(0, MEMORY_CITATION_MAX_COUNT)
        : current.citations;

    return this.store.updateMemory(projectId, memoryId, {
      kind,
      status: patch.status ?? current.status,
      pinned: patch.pinned ?? current.pinned,
      content,
      title: title?.trim() ? title.trim() : null,
      topics,
      citations,
      ...(fingerprint ? { fingerprint } : {}),
      updatedAt: now,
    });
  }

  remove(projectId: string, memoryId: string): Promise<boolean> {
    return this.store.deleteMemory(projectId, memoryId);
  }

  /**
   * The single agent-facing context block: active memories ordered newest
   * first, rendered through the shared bounded injection contract. Returns the
   * records actually represented in `text` so callers can report them.
   */
  async context(
    projectId: string,
    input: { limit?: number } = {},
  ): Promise<{ memories: MemoryRecord[]; text: string | null }> {
    const limit = Math.min(Math.max(input.limit ?? CONTEXT_DEFAULT_LIMIT, 1), CONTEXT_MAX_LIMIT);
    const memories = await this.store.listMemories(projectId, {
      status: 'active',
      pinnedFirst: true,
      limit,
    });
    if (memories.length === 0) return { memories: [], text: null };
    const plan = planMemoryInjection(
      memories.map((record) => ({
        kind: record.kind,
        content: record.content,
        title: record.title,
        fingerprint: record.fingerprint,
      })),
      { maxChars: MEMORY_INJECTION_MAX_CHARS },
    );
    const included = new Set(plan.included.map((entry) => entry.fingerprint));
    return {
      memories: memories.filter((memory) => included.has(memory.fingerprint)),
      text: plan.text,
    };
  }

  /**
   * Upsert model-extracted or human-derived statements into the shared library.
   * Re-observing an active statement merges citations/topics and bumps its
   * update time; an archived statement is a team decision and is never revived
   * automatically. Every candidate crosses the shared content contract here, so
   * no caller can persist secrets or out-of-contract statements.
   */
  async applyCandidates(
    projectId: string,
    items: readonly ApplyMemoryCandidate[],
  ): Promise<ApplyMemoryResult> {
    const result: ApplyMemoryResult = { created: 0, updated: 0, records: [] };
    for (const item of items) {
      const { candidate, now } = item;
      const content = normalizeMemoryContent(candidate.content);
      if (validateMemoryContent(content) !== null) continue;
      const kind = candidate.kind;
      const fingerprint = memoryFingerprint(kind, content);
      const title = candidate.title?.trim() || undefined;
      const topics = normalizeMemoryTopics(candidate.topics);

      const existing = await this.store.findByFingerprint(projectId, fingerprint);
      if (existing) {
        if (existing.status === 'archived') continue;
        const mergedCitations = mergeMemoryCitations(existing.citations, candidate.citations);
        const nextTitle = title ?? existing.title;
        const nextTopics = topics.length > 0 ? topics : existing.topics;
        const updated = await this.store.updateMemory(projectId, existing.id, {
          kind,
          content,
          ...(nextTitle !== undefined ? { title: nextTitle } : {}),
          topics: nextTopics,
          citations: mergedCitations,
          fingerprint,
          updatedAt: now,
        });
        if (updated) {
          result.updated += 1;
          result.records.push(updated);
        }
        continue;
      }

      const record = createMemoryRecord({
        projectId,
        kind,
        content,
        ...(title ? { title } : {}),
        topics,
        fingerprint,
        citations: candidate.citations,
        now,
      });
      record.id = mintMemoryRecordId();
      try {
        const inserted = await this.store.insertMemory(record);
        result.created += 1;
        result.records.push(inserted);
      } catch (error) {
        // Concurrent extraction of the same fingerprint can lose the insert
        // race against the unique key. Re-read and merge instead of failing.
        const raced = await this.store.findByFingerprint(projectId, fingerprint);
        if (!raced) throw error;
        if (raced.status === 'archived') continue;
        const mergedCitations = mergeMemoryCitations(raced.citations, candidate.citations);
        const updated = await this.store.updateMemory(projectId, raced.id, {
          citations: mergedCitations,
          updatedAt: now,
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
