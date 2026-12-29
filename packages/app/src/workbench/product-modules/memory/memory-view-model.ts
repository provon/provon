import type { MemoryRecord } from '$lib/api/memories';

/** Short list headline: the memory statement itself. */
export function memoryHeadline(memory: MemoryRecord): string {
  return memory.content.trim();
}

/** One-line preview of the statement for dense list rows. */
export function memoryPreview(memory: MemoryRecord, maxLength = 160): string {
  const text = memory.content.replace(/\s+/g, ' ').trim();
  return text.length <= maxLength ? text : `${text.slice(0, maxLength).trimEnd()}…`;
}
