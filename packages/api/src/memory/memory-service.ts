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
  type MemoryFingerprintScope,
  type MemoryListFilter,
  type MemoryRecord,
  type MemoryStatus,
  type MemoryStore,
  type MemoryVisibility,
} from '@provon/memory';
import { WorkspaceValidationError } from '@provon/tenancy/workspace-store';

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
  content: string;
  pinned?: boolean;
  topics?: readonly string[];
  citations?: readonly MemoryCitation[];
  /** Defaults to `org`; `project` requires `projectId`. */
  visibility?: MemoryVisibility;
  projectId?: string | null;
}

export interface MemoryReviseInput {
  content?: string;
  topics?: readonly string[];
  status?: MemoryStatus;
  pinned?: boolean;
  citations?: readonly MemoryCitation[];
  visibility?: MemoryVisibility;
  projectId?: string | null;
}

/** Memory scope for candidate upserts (extraction writes project-isolated rows). */
export interface MemoryCandidateScope {
  visibility?: MemoryVisibility;
  projectId?: string | null;
}

/** A content edit would collide with a different memory's fingerprint. */
export class MemoryConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryConflictError';
  }
}

/**
 * Memory use-case ring: one shared memory library per organization.
 *
 * Every row belongs to the organization. `visibility` decides whether it is
 * shared across projects (`org`) or isolated to its origin project
 * (`project`); the library lists every memory in the organization while agent
 * retrieval filters by the consuming project. Automatic extraction upserts
 * project-isolated candidates through {@link applyCandidates}, merging
 * citations into the existing row and never reviving an archived one.
 */
export class MemoryService {
  constructor(private readonly store: MemoryStore) {}

  list(orgId: string, filter?: MemoryListFilter) {
    return this.store.listMemories(orgId, filter);
  }

  get(orgId: string, memoryId: string) {
    return this.store.getMemory(orgId, memoryId);
  }

  /**
   * Explicitly add a memory to the organization library. Adding the exact
   * statement that already exists in the same visibility scope returns that
   * row; an archived row is reactivated.
   */
  async create(
    orgId: string,
    input: MemoryCreateInput,
    now: number = Date.now(),
  ): Promise<MemoryRecord> {
    const content = normalizeMemoryContent(input.content);
    const fingerprint = memoryFingerprint(content);
    const visibility = input.visibility ?? 'org';
    const projectId = input.projectId ?? null;
    if (visibility === 'project' && !projectId) {
      throw new WorkspaceValidationError('Project-scoped memories require a project.');
    }
    const scope: MemoryFingerprintScope = { visibility, projectId };
    const existing = await this.store.findByFingerprint(orgId, fingerprint, scope);
    if (existing) {
      if (existing.status === 'active') {
        if (input.pinned === undefined || input.pinned === existing.pinned) return existing;
        const pinned = await this.store.updateMemory(orgId, existing.id, {
          pinned: input.pinned,
          updatedAt: now,
        });
        return pinned ?? existing;
      }
      const restored = await this.store.updateMemory(orgId, existing.id, {
        status: 'active',
        ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
        updatedAt: now,
      });
      return restored ?? existing;
    }

    const record = createMemoryRecord({
      orgId,
      projectId,
      visibility,
      content,
      ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
      topics: normalizeMemoryTopics(input.topics),
      fingerprint,
      citations: (input.citations ?? []).slice(0, MEMORY_CITATION_MAX_COUNT),
      now,
    });
    record.id = mintMemoryRecordId();
    return this.store.insertMemory(record);
  }

  async revise(
    orgId: string,
    memoryId: string,
    patch: MemoryReviseInput,
    now: number = Date.now(),
  ): Promise<MemoryRecord | null> {
    const current = await this.store.getMemory(orgId, memoryId);
    if (!current) return null;

    const visibility = patch.visibility ?? current.visibility;
    const projectId = patch.projectId !== undefined ? patch.projectId : current.projectId;
    if (visibility === 'project' && !projectId) {
      throw new WorkspaceValidationError('Project-scoped memories require a project.');
    }
    const content =
      patch.content !== undefined ? normalizeMemoryContent(patch.content) : current.content;
    let fingerprint: string | undefined;
    if (content !== current.content) {
      fingerprint = memoryFingerprint(content);
      const scopeChanged = visibility !== current.visibility || projectId !== current.projectId;
      if (fingerprint !== current.fingerprint || scopeChanged) {
        const occupant = await this.store.findByFingerprint(orgId, fingerprint, {
          visibility,
          projectId,
        });
        if (occupant && occupant.id !== memoryId) {
          throw new MemoryConflictError('Another memory already holds this statement.');
        }
      }
    }
    const topics =
      patch.topics !== undefined ? normalizeMemoryTopics(patch.topics) : current.topics;
    const citations =
      patch.citations !== undefined
        ? patch.citations.slice(0, MEMORY_CITATION_MAX_COUNT)
        : current.citations;

    return this.store.updateMemory(orgId, memoryId, {
      status: patch.status ?? current.status,
      pinned: patch.pinned ?? current.pinned,
      visibility,
      projectId,
      content,
      topics,
      citations,
      ...(fingerprint ? { fingerprint } : {}),
      updatedAt: now,
    });
  }

  remove(orgId: string, memoryId: string): Promise<boolean> {
    return this.store.deleteMemory(orgId, memoryId);
  }

  /**
   * The single agent-facing context block. With a project it includes
   * organization-visible memories plus that project's isolated memories;
   * without one only organization-visible memories participate. Ordered
   * newest first and rendered through the shared bounded injection contract.
   */
  async context(
    orgId: string,
    input: { projectId?: string; limit?: number } = {},
  ): Promise<{ memories: MemoryRecord[]; text: string | null }> {
    const limit = Math.min(Math.max(input.limit ?? CONTEXT_DEFAULT_LIMIT, 1), CONTEXT_MAX_LIMIT);
    const memories = await this.store.listMemories(orgId, {
      status: 'active',
      pinnedFirst: true,
      limit,
      ...(input.projectId ? { projectId: input.projectId } : {}),
    });
    const visible = input.projectId
      ? memories
      : memories.filter((memory) => memory.visibility === 'org');
    if (visible.length === 0) return { memories: [], text: null };
    const plan = planMemoryInjection(
      visible.map((record) => ({
        content: record.content,
        fingerprint: record.fingerprint,
      })),
      { maxChars: MEMORY_INJECTION_MAX_CHARS },
    );
    const included = new Set(plan.included.map((entry) => entry.fingerprint));
    return {
      memories: visible.filter((memory) => included.has(memory.fingerprint)),
      text: plan.text,
    };
  }

  /**
   * Upsert model-extracted or human-derived statements into the organization
   * library. Re-observing an active statement in the same visibility scope
   * merges citations/topics and bumps its update time; an archived statement is
   * a team decision and is never revived automatically. Every candidate
   * crosses the shared content contract here, so no caller can persist secrets
   * or out-of-contract statements.
   */
  async applyCandidates(
    orgId: string,
    items: readonly ApplyMemoryCandidate[],
    scope: MemoryCandidateScope = {},
  ): Promise<ApplyMemoryResult> {
    const visibility = scope.visibility ?? (scope.projectId ? 'project' : 'org');
    const projectId = scope.projectId ?? null;
    if (visibility === 'project' && !projectId) {
      throw new WorkspaceValidationError('Project-scoped memories require a project.');
    }
    const fingerprintScope: MemoryFingerprintScope = { visibility, projectId };
    const result: ApplyMemoryResult = { created: 0, updated: 0, records: [] };
    for (const item of items) {
      const { candidate, now } = item;
      const content = normalizeMemoryContent(candidate.content);
      if (validateMemoryContent(content) !== null) continue;
      const fingerprint = memoryFingerprint(content);
      const topics = normalizeMemoryTopics(candidate.topics);

      const existing = await this.store.findByFingerprint(orgId, fingerprint, fingerprintScope);
      if (existing) {
        if (existing.status === 'archived') continue;
        const mergedCitations = mergeMemoryCitations(existing.citations, candidate.citations);
        const nextTopics = topics.length > 0 ? topics : existing.topics;
        const updated = await this.store.updateMemory(orgId, existing.id, {
          content,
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
        orgId,
        projectId,
        visibility,
        content,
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
        const raced = await this.store.findByFingerprint(orgId, fingerprint, fingerprintScope);
        if (!raced) throw error;
        if (raced.status === 'archived') continue;
        const mergedCitations = mergeMemoryCitations(raced.citations, candidate.citations);
        const updated = await this.store.updateMemory(orgId, raced.id, {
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
