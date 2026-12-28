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

/** Short list headline: explicit title when present, otherwise the statement. */
export function memoryHeadline(memory: MemoryRecord): string {
  return memory.title?.trim() || memory.content.trim();
}

/** One-line preview of the statement for dense list rows. */
export function memoryPreview(memory: MemoryRecord, maxLength = 160): string {
  const text = memory.content.replace(/\s+/g, ' ').trim();
  return text.length <= maxLength ? text : `${text.slice(0, maxLength).trimEnd()}…`;
}
