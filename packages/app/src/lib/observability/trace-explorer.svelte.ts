import type { FilterState } from '@provon/observability/list-filter';
import { defaultTimeRange } from '@provon/observability/time-range';
import type { TraceIssueFilter } from '@provon/observability/trace-summary/issue-filter';
import type { FacetState } from '$lib/components/data-views/types';
import type { TraceListItem, UserSummary } from '$lib/api/observability-read-model';
import type { TraceSearchMode } from '$lib/observability/trace-search-scope';
import type { TraceDetailViewMode } from '$lib/observability/trace-detail-view';

export type TraceExplorerIssue = 'all' | TraceIssueFilter;

export interface TraceExplorerListFilters {
  query: string;
  searchMode: TraceSearchMode;
  dateRange: string;
  facetState: FacetState;
  filterState: FilterState;
  issue: TraceExplorerIssue;
}

export type TraceExplorerView =
  | { kind: 'list'; filters: TraceExplorerListFilters }
  | { kind: 'conversation'; conversationId: string; requestedView?: TraceDetailViewMode | null }
  | { kind: 'trace'; trace: TraceListItem; requestedView?: TraceDetailViewMode | null }
  | { kind: 'user'; userId: string; user?: UserSummary | null };

interface TraceExplorerState {
  projectId: string;
  generation: number;
  stack: TraceExplorerView[];
}

let current = $state<TraceExplorerState | null>(null);
let generation = 0;

function createTraceExplorerListFilters(
  overrides: Partial<TraceExplorerListFilters> = {},
): TraceExplorerListFilters {
  return {
    query: '',
    searchMode: 'all',
    dateRange: defaultTimeRange,
    facetState: {},
    filterState: [],
    issue: 'all',
    ...overrides,
  };
}

export const traceExplorer = {
  get current() {
    return current;
  },
};

function openTraceExplorer(projectId: string, entry: TraceExplorerView): void {
  current = { projectId, generation: ++generation, stack: [entry] };
}

export function openTraceExplorerList(
  projectId: string,
  filters: Partial<TraceExplorerListFilters> = {},
): void {
  openTraceExplorer(projectId, { kind: 'list', filters: createTraceExplorerListFilters(filters) });
}

export function openTraceExplorerTrace(
  projectId: string,
  trace: TraceListItem,
  requestedView: TraceDetailViewMode | null = null,
): void {
  openTraceExplorer(projectId, { kind: 'trace', trace, requestedView });
}

export function openTraceExplorerUser(
  projectId: string,
  userId: string,
  user: UserSummary | null = null,
): void {
  openTraceExplorer(projectId, { kind: 'user', userId, user });
}

export function pushTraceExplorerView(entry: TraceExplorerView): void {
  if (!current) return;
  current = { ...current, stack: [...current.stack, entry] };
}

export function popTraceExplorerView(): void {
  if (!current) return;
  if (current.stack.length <= 1) {
    current = null;
    return;
  }
  current = { ...current, stack: current.stack.slice(0, -1) };
}

export function updateTraceExplorerListFilters(
  index: number,
  filters: TraceExplorerListFilters,
): void {
  if (!current) return;
  const entry = current.stack[index];
  if (!entry || entry.kind !== 'list') return;
  const stack = current.stack.slice();
  stack[index] = { ...entry, filters };
  current = { ...current, stack };
}

export function closeTraceExplorer(): void {
  current = null;
}
