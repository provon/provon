import { looksLikeMemorySecret } from './memory-secrets.js';

/**
 * Lifecycle state of a project memory. `active` memories are the team's shared
 * knowledge and feed every agent context; `archived` memories stay in the
 * library for review but are excluded from retrieval and context. Deletion
 * removes the row outright.
 */
export const MEMORY_STATUSES = ['active', 'archived'] as const;

export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export const MEMORY_STATUS_LABELS: Record<MemoryStatus, string> = {
  active: 'Active',
  archived: 'Archived',
};

export function isMemoryStatus(value: unknown): value is MemoryStatus {
  return typeof value === 'string' && (MEMORY_STATUSES as readonly string[]).includes(value);
}

/**
 * Consumption reach of an organization memory. `org` memories are shared with
 * every project in the organization; `project` memories stay isolated to their
 * origin project (`projectId`). The memory library always lists every row in
 * the organization regardless of visibility.
 */
export const MEMORY_VISIBILITIES = ['org', 'project'] as const;

export type MemoryVisibility = (typeof MEMORY_VISIBILITIES)[number];

export function isMemoryVisibility(value: unknown): value is MemoryVisibility {
  return typeof value === 'string' && (MEMORY_VISIBILITIES as readonly string[]).includes(value);
}

/**
 * The durable memory record. One row is one actionable statement the team —
 * people and agents — may reuse in later sessions. Every memory belongs to the
 * organization; `visibility` decides whether it is shared across the
 * organization or isolated to its origin project.
 */
export interface MemoryCitation {
  conversationId: string;
  traceId?: string;
  /** Stable evidence reference (message/entry id) inside the trajectory. */
  evidenceRef?: string;
  /** Short verbatim excerpt proving the statement was grounded. */
  excerpt?: string;
}

export interface MemoryRecord {
  id: string;
  orgId: string;
  /** Origin project (null for organization-authoring without a project). */
  projectId: string | null;
  visibility: MemoryVisibility;
  /** Lifecycle state; `archived` rows are retained but excluded from retrieval. */
  status: MemoryStatus;
  /** Human-curated top-layer marker: pinned rows are injected first and never auto-archived. */
  pinned: boolean;
  /** Concise, self-contained statement an agent can act on next session. */
  content: string;
  topics: string[];
  /** Content fingerprint used for idempotent dedup. */
  fingerprint: string;
  citations: MemoryCitation[];
  createdAt: number;
  updatedAt: number;
}

export interface MemoryRecordInput {
  orgId: string;
  projectId?: string | null;
  visibility?: MemoryVisibility;
  status?: MemoryStatus;
  pinned?: boolean;
  content: string;
  topics?: readonly string[];
  fingerprint: string;
  citations: readonly MemoryCitation[];
  now: number;
}

export const MEMORY_CONTENT_MIN_LENGTH = 8;
export const MEMORY_CONTENT_MAX_LENGTH = 1_000;
export const MEMORY_TOPIC_MAX_LENGTH = 80;
export const MEMORY_TOPIC_MAX_COUNT = 12;
export const MEMORY_CITATION_MAX_COUNT = 8;

/** Normalize arbitrary statement text to the single-line stored form. */
export function normalizeMemoryContent(content: string): string {
  return content.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/** The single content contract shared by extraction, API writes and DB checks. */
export function validateMemoryContent(content: string): string | null {
  const normalized = normalizeMemoryContent(content);
  if (normalized.length < MEMORY_CONTENT_MIN_LENGTH) {
    return `content must be at least ${MEMORY_CONTENT_MIN_LENGTH} characters`;
  }
  if (normalized.length > MEMORY_CONTENT_MAX_LENGTH) {
    return `content must be at most ${MEMORY_CONTENT_MAX_LENGTH} characters`;
  }
  if (looksLikeMemorySecret(normalized)) {
    return 'content must not contain secrets or credentials';
  }
  return null;
}

/** Normalize topic tags: trim, cap length, drop blanks/duplicates, cap count. */
export function normalizeMemoryTopics(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const topics: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const topic = entry.trim().slice(0, MEMORY_TOPIC_MAX_LENGTH);
    const key = topic.toLowerCase();
    if (!topic || seen.has(key)) continue;
    seen.add(key);
    topics.push(topic);
    if (topics.length >= MEMORY_TOPIC_MAX_COUNT) break;
  }
  return topics;
}

/**
 * Merge citation lists by `(conversationId, evidenceRef|excerpt)` identity,
 * preserving order and the bounded citation cap. Used by extraction upserts and
 * reconciliation merges so re-observed evidence is additive, never overwritten.
 */
export function mergeMemoryCitations(
  existing: readonly MemoryCitation[],
  incoming: readonly MemoryCitation[],
): MemoryCitation[] {
  const seen = new Set<string>();
  const merged: MemoryCitation[] = [];
  for (const citation of [...existing, ...incoming]) {
    const key = `${citation.conversationId}:${citation.evidenceRef ?? citation.excerpt ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(citation);
    if (merged.length >= MEMORY_CITATION_MAX_COUNT) break;
  }
  return merged;
}

export function createMemoryRecord(input: MemoryRecordInput): MemoryRecord {
  const now = input.now;
  const visibility = input.visibility ?? 'org';
  const projectId = input.projectId ?? null;
  if (visibility === 'project' && !projectId) {
    throw new Error('Project-scoped memories require a projectId');
  }
  return {
    id: '',
    orgId: input.orgId,
    projectId,
    visibility,
    status: input.status ?? 'active',
    pinned: input.pinned ?? false,
    content: input.content,
    topics: [...(input.topics ?? [])].slice(0, MEMORY_TOPIC_MAX_COUNT),
    fingerprint: input.fingerprint,
    citations: [...input.citations].slice(0, MEMORY_CITATION_MAX_COUNT),
    createdAt: now,
    updatedAt: now,
  };
}

/** Structural guard for rows crossing the persistence/API boundary. */
export function isMemoryRecord(value: unknown): value is MemoryRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    typeof record.orgId === 'string' &&
    (record.projectId === null || typeof record.projectId === 'string') &&
    isMemoryVisibility(record.visibility) &&
    typeof record.content === 'string' &&
    isMemoryStatus(record.status) &&
    typeof record.pinned === 'boolean' &&
    Array.isArray(record.citations)
  );
}
