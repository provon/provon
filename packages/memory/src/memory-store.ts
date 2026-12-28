import type { MemoryKind } from './memory-kinds.js';
import type { MemoryRecord, MemoryStatus } from './memory-record.js';

/** Status scope for reads. `all` includes archived rows. */
export type MemoryStatusScope = MemoryStatus | 'all';

/**
 * Persistence port for the memory domain. The domain owns the shape and
 * lifecycle; `@provon/meta-store` provides the Drizzle adapter for libSQL and
 * D1. The port is deliberately small: it stores current memories and supports
 * idempotent fingerprint lookup and keyword listing.
 */
export interface MemoryListFilter {
  kind?: MemoryKind;
  /** Free-text match against title, content, and topics. */
  query?: string;
  /**
   * Lifecycle scope. Defaults to `active` so ordinary callers never read
   * archived rows; the management surface passes `all`.
   */
  status?: MemoryStatusScope;
  /**
   * Order pinned rows first, then newest-updated. Used by the injected context
   * window so curated facts stay in the bounded top layer; management listings
   * keep plain newest-first order.
   */
  pinnedFirst?: boolean;
  limit?: number;
  offset?: number;
}

export interface MemoryStore {
  insertMemory(record: MemoryRecord): Promise<MemoryRecord>;
  getMemory(projectId: string, memoryId: string): Promise<MemoryRecord | null>;
  /**
   * Finds the single row carrying a project fingerprint. Fingerprint is the
   * unique natural key, so a re-observed fact merges into the same row instead
   * of colliding.
   */
  findByFingerprint(projectId: string, fingerprint: string): Promise<MemoryRecord | null>;
  /** Newest-updated first, optionally filtered by kind, status and query. */
  listMemories(projectId: string, filter?: MemoryListFilter): Promise<MemoryRecord[]>;
  updateMemory(
    projectId: string,
    memoryId: string,
    patch: {
      kind?: MemoryKind;
      status?: MemoryStatus;
      pinned?: boolean;
      content?: string;
      title?: string | null;
      topics?: string[];
      citations?: MemoryRecord['citations'];
      fingerprint?: string;
      updatedAt: number;
    },
  ): Promise<MemoryRecord | null>;
  /** Hard-delete one memory. Returns whether a row was deleted. */
  deleteMemory(projectId: string, memoryId: string): Promise<boolean>;
}
