import { isMemoryKind, type MemoryKind } from './memory-kinds.js';

/**
 * The durable memory record. One row is one actionable statement the project
 * may reuse in later agent sessions. Memories are project-scoped in phase one:
 * there is no user or organization axis.
 *
 * There is deliberately no soft lifecycle status: a memory is either present
 * or deleted. Deletion is a hard row remove plus a fingerprint tombstone that
 * blocks revival, so an explicit delete stays durable while edits keep the same
 * row and fingerprint. Extraction run history stays in telemetry and is never
 * duplicated here (same split as Findings).
 */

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
  /** Content+kind fingerprint used for idempotent dedup. */
  fingerprint: string;
  citations: MemoryCitation[];
  createdAt: number;
  updatedAt: number;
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
    fingerprint: input.fingerprint,
    citations: [...input.citations].slice(0, MEMORY_CITATION_MAX_COUNT),
    createdAt: now,
    updatedAt: now,
    revision: 1,
  };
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
    Array.isArray(record.citations)
  );
}
