import type { MemoryRecord, MemoryStatus, MemoryVisibility } from './memory-record.js';

/** Status scope for reads. `all` includes archived rows. */
export type MemoryStatusScope = MemoryStatus | 'all';

/** Visibility/project scope a fingerprint lookup is unique within. */
export interface MemoryFingerprintScope {
  visibility: MemoryVisibility;
  /** Required when `visibility` is `project`. */
  projectId?: string | null;
}

/**
 * Persistence port for the memory domain. Memories belong to an organization;
 * `visibility` controls whether a row is shared across the organization or
 * isolated to its origin project. `@provon/meta-store` provides the Drizzle
 * adapter for libSQL and D1.
 */
export interface MemoryListFilter {
  /** Free-text match against content and topics. */
  query?: string;
  /**
   * Lifecycle scope. Defaults to `active` so ordinary callers never read
   * archived rows; the management surface passes `all`.
   */
  status?: MemoryStatusScope;
  /**
   * Consumption scope. When set, only organization-visible memories and this
   * project's isolated memories are returned. Omit it to read the whole
   * organization library (management surfaces).
   */
  projectId?: string;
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
  getMemory(orgId: string, memoryId: string): Promise<MemoryRecord | null>;
  /**
   * Finds the single row carrying a fingerprint within its consumption scope
   * (organization-wide for `org` memories, project-wide for `project`
   * memories), so a re-observed fact merges into the same row instead of
   * colliding.
   */
  findByFingerprint(
    orgId: string,
    fingerprint: string,
    scope: MemoryFingerprintScope,
  ): Promise<MemoryRecord | null>;
  /** Newest-updated first, optionally filtered by status, query and project consumption scope. */
  listMemories(orgId: string, filter?: MemoryListFilter): Promise<MemoryRecord[]>;
  updateMemory(
    orgId: string,
    memoryId: string,
    patch: {
      status?: MemoryStatus;
      visibility?: MemoryVisibility;
      projectId?: string | null;
      pinned?: boolean;
      content?: string;
      topics?: string[];
      citations?: MemoryRecord['citations'];
      fingerprint?: string;
      updatedAt: number;
    },
  ): Promise<MemoryRecord | null>;
  /** Hard-delete one memory. Returns whether a row was deleted. */
  deleteMemory(orgId: string, memoryId: string): Promise<boolean>;
}
