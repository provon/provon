import type { SearchWidgetMode } from '@provon/observability/dashboards/definition';
import { defaultTimeRange } from '@provon/observability/time-range';
import type { TraceExplorerListFilters } from '$lib/observability/trace-explorer.svelte';
import { traceSearchScopeOptions, type TraceSearchScopeOption } from './trace-search-scope-options';
import Wand from '@lucide/svelte/icons/wand-sparkles';

export type ProjectSearchMode = SearchWidgetMode;

type ProjectSearchOption = Omit<TraceSearchScopeOption, 'value'> & {
  value: ProjectSearchMode;
};

const autoSearchOption: ProjectSearchOption = {
  value: 'auto',
  label: 'Auto',
  menuLabel: 'Auto-detect',
  icon: Wand,
  placeholder: 'Search a trace ID, conversation ID, or user ID...',
};

export const projectSearchOptions: ProjectSearchOption[] = [
  autoSearchOption,
  ...traceSearchScopeOptions,
];

const TRACE_ID_PATTERN = /^[0-9a-f]{32}$/i;

export function resolveProjectSearchFilters(
  mode: ProjectSearchMode,
  rawQuery: string,
): TraceExplorerListFilters | null {
  const query = rawQuery.trim();
  if (!query) return null;

  if (mode === 'auto' && TRACE_ID_PATTERN.test(query)) {
    return {
      query,
      searchMode: 'all',
      dateRange: defaultTimeRange,
      facetState: {},
      filterState: [],
      issue: 'all',
    };
  }

  return {
    query,
    searchMode: mode === 'auto' ? 'all' : mode,
    dateRange: defaultTimeRange,
    facetState: {},
    filterState: [],
    issue: 'all',
  };
}
