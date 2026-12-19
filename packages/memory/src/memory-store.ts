import type { MemoryKind } from './memory-kinds.js';
import type { MemoryRecord, MemoryStatus } from './memory-record.js';

/**
 * Persistence port for the memory domain. The domain owns the shape and
 * lifecycle; `@provon/meta-store` provides the Drizzle adapter for libSQL and
 * D1. The port is deliberately small: it stores current memories and supports
 * idempotent fingerprint lookup, retrieval, and forgetting.
 */

export interface MemoryListFilter {
  kind?: MemoryKind;
  status?: MemoryStatus;
  /** Free-text match against title, content, and topics. */
  query?: string;
  limit?: number;
  offset?: number;
}

/**
 * Retrieval-side filter for agent-facing reads. Only active, unexpired rows
 * qualify; `nowMs` makes the freshness boundary explicit and testable.
 */
export interface MemorySearchFilter {
  kind?: MemoryKind;
  /** Free-text match against title, content, and topics; empty lists recent. */
  query?: string;
  limit?: number;
  nowMs: number;
}

export interface MemoryStore {
  ensureProject(projectId: string): Promise<void>;
  insertMemory(record: MemoryRecord): Promise<MemoryRecord>;
  getMemory(projectId: string, memoryId: string): Promise<MemoryRecord | null>;
  /**
   * Finds the single row carrying a project fingerprint regardless of its
   * status. Fingerprint is the unique natural key, so a re-observed fact can
   * reactivate a previously expired/superseded row instead of colliding.
   */
  findByFingerprint(projectId: string, fingerprint: string): Promise<MemoryRecord | null>;
  listMemories(projectId: string, filter?: MemoryListFilter): Promise<MemoryRecord[]>;
  /** Active + unexpired keyword retrieval for MCP/context read paths. */
  searchMemories(projectId: string, filter: MemorySearchFilter): Promise<MemoryRecord[]>;
  updateMemory(
    projectId: string,
    memoryId: string,
    patch: {
      content?: string;
      title?: string | null;
      topics?: string[];
      citations?: MemoryRecord['citations'];
      confidence?: number;
      status?: MemoryStatus;
      expiresAt?: number | null;
      fingerprint?: string;
      revision?: number;
      updatedAt: number;
    },
  ): Promise<MemoryRecord | null>;
  deleteMemory(projectId: string, memoryId: string): Promise<boolean>;
  /** Flip due active memories to expired; returns the number changed. */
  expireMemories(nowMs: number, limit?: number): Promise<number>;
}
