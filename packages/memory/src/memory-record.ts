import { isMemoryKind, type MemoryKind } from './memory-kinds.js';

/**
 * The durable memory record. One row is one actionable statement the project
 * may reuse in later agent sessions. Memories are project-scoped in phase one:
 * there is no user or organization axis.
 *
 * `status` is the current-state lifecycle; extraction run history stays in
 * telemetry and is never duplicated here (same split as Findings).
 */

export type MemoryStatus = 'active' | 'superseded' | 'expired';

export const MEMORY_STATUSES = ['active', 'superseded', 'expired'] as const;

export interface MemoryCitation {
  conversationId: string;
  traceId?: string;
  spanId?: string;
  /** Stable evidence reference (message/entry id) inside the trajectory. */
  evidenceRef?: string;
  /** Short verbatim excerpt proving the statement was grounded. */
  excerpt?: string;
}

export interface MemoryRecord {
  id: string;
  projectId: string;
  /** The rule that produced the current revision. */
  ruleId: string;
  kind: MemoryKind;
  /** Concise, self-contained statement an agent can act on next session. */
  content: string;
  /** Optional short title for lists and retrieval. */
  title?: string;
  topics: string[];
  confidence: number;
  status: MemoryStatus;
  /** Content+kind fingerprint used for idempotent dedup. */
  fingerprint: string;
  citations: MemoryCitation[];
  createdAt: number;
  updatedAt: number;
  /** Epoch ms; null means the memory does not expire. */
  expiresAt: number | null;
  revision: number;
}

export interface MemoryRecordInput {
  projectId: string;
  ruleId: string;
  kind: MemoryKind;
  content: string;
  title?: string;
  topics?: readonly string[];
  confidence: number;
  fingerprint: string;
  citations: readonly MemoryCitation[];
  now: number;
  expiresAt?: number | null;
}

export const MEMORY_CONTENT_MAX_LENGTH = 1_000;
export const MEMORY_TITLE_MAX_LENGTH = 160;
export const MEMORY_TOPIC_MAX_COUNT = 12;
export const MEMORY_CITATION_MAX_COUNT = 8;

export function createMemoryRecord(input: MemoryRecordInput): MemoryRecord {
  const now = input.now;
  return {
    id: '',
    projectId: input.projectId,
    ruleId: input.ruleId,
    kind: input.kind,
    content: input.content,
    ...(input.title?.trim() ? { title: input.title.trim() } : {}),
    topics: [...(input.topics ?? [])].slice(0, MEMORY_TOPIC_MAX_COUNT),
    confidence: input.confidence,
    status: 'active',
    fingerprint: input.fingerprint,
    citations: [...input.citations].slice(0, MEMORY_CITATION_MAX_COUNT),
    createdAt: now,
    updatedAt: now,
    expiresAt: input.expiresAt ?? null,
    revision: 1,
  };
}

export function isMemoryStatus(value: unknown): value is MemoryStatus {
  return typeof value === 'string' && (MEMORY_STATUSES as readonly string[]).includes(value);
}

/** A memory is retrievable when active and not past its expiry. */
export function isMemoryRetrievable(record: MemoryRecord, nowMs: number): boolean {
  if (record.status !== 'active') return false;
  if (record.expiresAt !== null && record.expiresAt <= nowMs) return false;
  return true;
}

/** Structural guard for rows crossing the persistence/API boundary. */
export function isMemoryRecord(value: unknown): value is MemoryRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    typeof record.projectId === 'string' &&
    typeof record.content === 'string' &&
    isMemoryKind(record.kind) &&
    isMemoryStatus(record.status) &&
    Array.isArray(record.citations)
  );
}
