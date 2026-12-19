import { MEMORY_KIND_LABELS, type MemoryKind } from '@provon/memory';
import type { MemoryRecord, MemoryStatus } from '$lib/api/memories';
import type { BadgeVariant } from '$lib/components/ui/badge';

export const MEMORY_STATUS_LABELS: Record<MemoryStatus, string> = {
  active: 'Active',
  superseded: 'Superseded',
  expired: 'Expired',
};

export function memoryKindLabel(kind: MemoryKind): string {
  return MEMORY_KIND_LABELS[kind] ?? kind;
}

export function memoryStatusLabel(status: MemoryStatus): string {
  return MEMORY_STATUS_LABELS[status] ?? status;
}

export function memoryStatusBadgeVariant(status: MemoryStatus): BadgeVariant {
  if (status === 'active') return 'success';
  if (status === 'expired') return 'warning';
  return 'secondary';
}

export function memoryKindBadgeVariant(kind: MemoryKind): BadgeVariant {
  switch (kind) {
    case 'user_preference':
      return 'info';
    case 'project_convention':
      return 'default';
    case 'architecture_decision':
      return 'warning';
    case 'environment_fact':
      return 'secondary';
    case 'workflow':
      return 'success';
    default:
      return 'outline';
  }
}

export function formatConfidence(confidence: number): string {
  return `${Math.round(Math.max(0, Math.min(1, confidence)) * 100)}%`;
}

/** Short list headline: explicit title when present, otherwise the statement. */
export function memoryHeadline(memory: MemoryRecord): string {
  return memory.title?.trim() || memory.content.trim();
}

/** One-line preview of the statement for dense list rows. */
export function memoryPreview(memory: MemoryRecord, maxLength = 160): string {
  const text = memory.content.replace(/\s+/g, ' ').trim();
  return text.length <= maxLength ? text : `${text.slice(0, maxLength).trimEnd()}…`;
}

export interface MemoryFilters {
  query: string;
  kind: MemoryKind | 'all';
  status: MemoryStatus | 'all';
}

export const EMPTY_MEMORY_FILTERS: MemoryFilters = {
  query: '',
  kind: 'all',
  status: 'all',
};

export function memoryMatchesFilters(
  memory: MemoryRecord,
  filters: MemoryFilters,
  nowMs: number = Date.now(),
): boolean {
  if (filters.kind !== 'all' && memory.kind !== filters.kind) return false;
  if (filters.status !== 'all' && effectiveMemoryStatus(memory, nowMs) !== filters.status)
    return false;
  const term = filters.query.trim().toLowerCase();
  if (!term) return true;
  const haystack = [
    memory.title ?? '',
    memory.content,
    memory.kind,
    memory.topics.join(' '),
    memory.ruleId,
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(term);
}

export function filterMemories(
  memories: readonly MemoryRecord[],
  filters: MemoryFilters,
  nowMs: number = Date.now(),
): MemoryRecord[] {
  return memories.filter((memory) => memoryMatchesFilters(memory, filters, nowMs));
}

export interface MemorySummary {
  total: number;
  active: number;
  superseded: number;
  expired: number;
  byKind: Record<MemoryKind, number>;
}

export function summarizeMemories(
  memories: readonly MemoryRecord[],
  nowMs: number = Date.now(),
): MemorySummary {
  const byKind = {
    user_preference: 0,
    project_convention: 0,
    architecture_decision: 0,
    environment_fact: 0,
    workflow: 0,
  } satisfies Record<MemoryKind, number>;
  let active = 0;
  let superseded = 0;
  let expired = 0;
  for (const memory of memories) {
    byKind[memory.kind] += 1;
    const status = effectiveMemoryStatus(memory, nowMs);
    if (status === 'active') active += 1;
    else if (status === 'superseded') superseded += 1;
    else if (status === 'expired') expired += 1;
  }
  return { total: memories.length, active, superseded, expired, byKind };
}

/** Active memories are the ones injection and search actually surface. */
export function isUsable(memory: MemoryRecord, nowMs: number = Date.now()): boolean {
  return effectiveMemoryStatus(memory, nowMs) === 'active';
}

/**
 * Effective lifecycle state for display/filtering. A row still persisted as
 * active but past its TTL is presented as expired so the library stays correct
 * between maintenance sweeps; the sweep later persists the transition.
 */
export function effectiveMemoryStatus(
  memory: MemoryRecord,
  nowMs: number = Date.now(),
): MemoryStatus {
  if (memory.status === 'active' && memory.expiresAt !== null && memory.expiresAt <= nowMs) {
    return 'expired';
  }
  return memory.status;
}
