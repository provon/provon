import type { MemoryKind } from './memory-kinds.js';
import type { MemoryRecord, MemoryStatus } from './memory-record.js';

/** Status scope for management reads. `all` includes invalidated rows. */
export type MemoryStatusScope = MemoryStatus | 'all';

/**
 * Persistence port for the memory domain. The domain owns the shape and
 * lifecycle; `@provon/meta-store` provides the Drizzle adapter for libSQL and
 * D1. The port is deliberately small: it stores current memories and supports
 * idempotent fingerprint lookup, retrieval, and forgetting.
 */

export interface MemoryListFilter {
  kind?: MemoryKind;
  /** Free-text match against title, content, and topics. */
  query?: string;
  /**
   * Lifecycle scope. Defaults to `active` so ordinary callers never read
   * invalidated rows; the management surface passes `all`.
   */
  status?: MemoryStatusScope;
  limit?: number;
  offset?: number;
}

/** Retrieval-side filter for agent-facing reads. */
export interface MemorySearchFilter {
  kind?: MemoryKind;
  /** Free-text match against title, content, and topics; empty lists recent. */
  query?: string;
  /** Agent reads stay active-only unless explicitly set to `all`. */
  status?: MemoryStatusScope;
  limit?: number;
  /**
   * Ordering override. Default preserves the query-aware ranking (confidence
   * then recency when a term matches, otherwise recency). `confidence` yields
   * the stable high-value core for session-start baseline injection.
   */
  sort?: 'relevance' | 'recent' | 'confidence';
}

export interface MemoryStore {
  ensureProject(projectId: string): Promise<void>;
  insertMemory(record: MemoryRecord): Promise<MemoryRecord>;
  getMemory(projectId: string, memoryId: string): Promise<MemoryRecord | null>;
  /**
   * Finds the single row carrying a project fingerprint. Fingerprint is the
   * unique natural key, so a re-observed fact merges into the same row instead
   * of colliding.
   */
  findByFingerprint(projectId: string, fingerprint: string): Promise<MemoryRecord | null>;
  listMemories(projectId: string, filter?: MemoryListFilter): Promise<MemoryRecord[]>;
  /** Keyword retrieval for context read paths. */
  searchMemories(projectId: string, filter: MemorySearchFilter): Promise<MemoryRecord[]>;
  updateMemory(
    projectId: string,
    memoryId: string,
    patch: {
      kind?: MemoryKind;
      status?: MemoryStatus;
      content?: string;
      title?: string | null;
      topics?: string[];
      citations?: MemoryRecord['citations'];
      confidence?: number;
      fingerprint?: string;
      revision?: number;
      updatedAt: number;
    },
  ): Promise<MemoryRecord | null>;
  /**
   * Hard-delete one memory and record a project-scoped deletion tombstone for
   * its fingerprint. The tombstone is written before the row is removed so a
   * concurrent sync cannot resurrect the statement. Returns whether a row was
   * deleted.
   */
  deleteMemory(projectId: string, memoryId: string): Promise<boolean>;
  /**
   * Return the fingerprints among `fingerprints` that have a deletion tombstone
   * in the project. Sync/extraction must skip these so a globally deleted
   * statement is never re-inserted or reactivated.
   */
  findTombstonedFingerprints(projectId: string, fingerprints: readonly string[]): Promise<string[]>;
}
