import type { MemoryRecord } from '$lib/api/memories';
import { confidenceBucket } from './memory-view-model';

/**
 * The single grouping dimension of the memory library: lifecycle status.
 * `active` memories feed agents; `invalid` ones are retained for review but
 * excluded from retrieval. The toolbar shows exactly these two tabs.
 */
export type MemoryStatusTab = 'active' | 'invalid';

export const ACTIVE_STATUS_TAB: MemoryStatusTab = 'active';

export interface MemoryConsoleState {
  query: string;
  status: MemoryStatusTab;
  /** Confidence bucket facet values. */
  confidence: readonly string[];
  /** Kind facet values. */
  kind: readonly string[];
}

export function memoryMatchesQuery(memory: MemoryRecord, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const haystack = [
    memory.title ?? '',
    memory.content,
    memory.kind,
    memory.topics.join(' '),
    memory.ruleId,
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(normalizedQuery);
}

export function memoryMatchesConfidence(
  memory: MemoryRecord,
  selectedBuckets: readonly string[],
): boolean {
  if (selectedBuckets.length === 0) return true;
  return selectedBuckets.includes(confidenceBucket(memory.confidence));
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
  if (!memoryMatchesConfidence(memory, state.confidence)) return false;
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

/** Rows for confidence option counts: query + kind + status tab. */
export function confidenceFacetRows(
  memories: readonly MemoryRecord[],
  state: MemoryConsoleState,
): MemoryRecord[] {
  const term = state.query.trim().toLowerCase();
  return memories.filter(
    (memory) =>
      memoryMatchesQuery(memory, term) &&
      memoryMatchesKindFacet(memory, state.kind) &&
      memoryMatchesStatus(memory, state.status),
  );
}

/** Rows for kind option counts: query + confidence + status tab. */
export function kindFacetRows(
  memories: readonly MemoryRecord[],
  state: MemoryConsoleState,
): MemoryRecord[] {
  const term = state.query.trim().toLowerCase();
  return memories.filter(
    (memory) =>
      memoryMatchesQuery(memory, term) &&
      memoryMatchesConfidence(memory, state.confidence) &&
      memoryMatchesStatus(memory, state.status),
  );
}

export interface StatusCounts {
  active: number;
  invalid: number;
}

export function countByStatus(rows: readonly MemoryRecord[]): StatusCounts {
  const counts: StatusCounts = { active: 0, invalid: 0 };
  for (const memory of rows) {
    if (memory.status === 'invalid') counts.invalid += 1;
    else counts.active += 1;
  }
  return counts;
}

/** Parse the status tab from the URL. Anything absent/unknown means active. */
export function parseStatusTab(params: URLSearchParams): MemoryStatusTab {
  return params.get('status') === 'invalid' ? 'invalid' : 'active';
}

/** Serialize the status tab to its URL value; active is the clean default. */
export function statusUrlValue(status: MemoryStatusTab): string | null {
  return status === 'invalid' ? 'invalid' : null;
}
