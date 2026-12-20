import { MEMORY_KIND_LABELS, type MemoryKind } from '@provon/memory';
import type { MemoryRecord } from '$lib/api/memories';
import type { BadgeVariant } from '$lib/components/ui/badge';

export function memoryKindLabel(kind: MemoryKind): string {
  return MEMORY_KIND_LABELS[kind] ?? kind;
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
}

export const EMPTY_MEMORY_FILTERS: MemoryFilters = {
  query: '',
  kind: 'all',
};

export function memoryMatchesFilters(memory: MemoryRecord, filters: MemoryFilters): boolean {
  if (filters.kind !== 'all' && memory.kind !== filters.kind) return false;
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
): MemoryRecord[] {
  return memories.filter((memory) => memoryMatchesFilters(memory, filters));
}

export interface MemorySummary {
  total: number;
  byKind: Record<MemoryKind, number>;
}

export function summarizeMemories(memories: readonly MemoryRecord[]): MemorySummary {
  const byKind = {
    user_preference: 0,
    project_convention: 0,
    architecture_decision: 0,
    environment_fact: 0,
    workflow: 0,
  } satisfies Record<MemoryKind, number>;
  for (const memory of memories) {
    byKind[memory.kind] += 1;
  }
  return { total: memories.length, byKind };
}
