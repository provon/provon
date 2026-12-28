import type { MemoryRecord } from '$lib/api/memories';

/**
 * The single grouping dimension of the memory library: lifecycle status.
 * `active` memories feed every agent; `archived` ones stay for review but are
 * excluded from retrieval and context. The toolbar shows exactly these two tabs.
 */
export type MemoryStatusTab = 'active' | 'archived';

export const ACTIVE_STATUS_TAB: MemoryStatusTab = 'active';

export interface MemoryConsoleState {
  query: string;
  status: MemoryStatusTab;
  /** Kind facet values. */
  kind: readonly string[];
}

export function memoryMatchesQuery(memory: MemoryRecord, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const haystack = [memory.title ?? '', memory.content, memory.kind, memory.topics.join(' ')]
    .join(' ')
    .toLowerCase();
  return haystack.includes(normalizedQuery);
}

export function memoryMatchesKindFacet(
  memory: MemoryRecord,
  selectedKinds: readonly string[],
): boolean {
  if (selectedKinds.length === 0) return true;
  return selectedKinds.includes(memory.kind);
}

export function memoryMatchesStatus(memory: MemoryRecord, status: MemoryStatusTab): boolean {
  return memory.status === status;
}

/** Query + rail facets shared by both the counts and the rows. */
function matchesBaseFilters(
  memory: MemoryRecord,
  state: MemoryConsoleState,
  term: string,
): boolean {
  if (!memoryMatchesQuery(memory, term)) return false;
  return memoryMatchesKindFacet(memory, state.kind);
}

/**
 * Rows after search and the rail facets, excluding the status tab itself.
 * Status tab counts are computed from this set so the counts stay contextual.
 */
export function statusCountBaseRows(
  memories: readonly MemoryRecord[],
  state: MemoryConsoleState,
): MemoryRecord[] {
  const term = state.query.trim().toLowerCase();
  return memories.filter((memory) => matchesBaseFilters(memory, state, term));
}

/** Final visible rows: the status tab applied on top of the base filters. */
export function applyMemoryConsole(
  memories: readonly MemoryRecord[],
  state: MemoryConsoleState,
): MemoryRecord[] {
  const term = state.query.trim().toLowerCase();
  return memories.filter(
    (memory) =>
      matchesBaseFilters(memory, state, term) && memoryMatchesStatus(memory, state.status),
  );
}

/** Rows for kind option counts: query + status tab. */
export function kindFacetRows(
  memories: readonly MemoryRecord[],
  state: MemoryConsoleState,
): MemoryRecord[] {
  const term = state.query.trim().toLowerCase();
  return memories.filter(
    (memory) => memoryMatchesQuery(memory, term) && memoryMatchesStatus(memory, state.status),
  );
}

export interface StatusCounts {
  active: number;
  archived: number;
}

export function countByStatus(rows: readonly MemoryRecord[]): StatusCounts {
  const counts: StatusCounts = { active: 0, archived: 0 };
  for (const memory of rows) {
    if (memory.status === 'archived') counts.archived += 1;
    else counts.active += 1;
  }
  return counts;
}

/** Parse the status tab from the URL. Anything absent/unknown means active. */
export function parseStatusTab(params: URLSearchParams): MemoryStatusTab {
  return params.get('status') === 'archived' ? 'archived' : 'active';
}

/** Serialize the status tab to its URL value; active is the clean default. */
export function statusUrlValue(status: MemoryStatusTab): string | null {
  return status === 'archived' ? 'archived' : null;
}
