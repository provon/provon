import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import type { SearchWidgetMode } from '@provon/observability/dashboards/definition';
import type { TraceSearchMode } from '$lib/observability/trace-search-scope';
import { writeTraceQueryState } from '$lib/observability/trace-query-state';
import { defaultTimeRange } from '@provon/observability/time-range';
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

export function resolveProjectSearchHref(
  projectSlug: string,
  mode: ProjectSearchMode,
  rawQuery: string,
): string | null {
  const query = rawQuery.trim();
  if (!query) return null;

  if (mode === 'auto' && TRACE_ID_PATTERN.test(query)) {
    return workspaceProjectRoutes.session(projectSlug, query);
  }

  return workspaceProjectRoutes.traces(projectSlug, {
    search: traceSearchParams(query, mode === 'auto' ? 'all' : mode),
  });
}

function traceSearchParams(query: string, mode: TraceSearchMode): URLSearchParams {
  const search = new URLSearchParams();
  writeTraceQueryState(search, {
    query,
    searchMode: mode,
    dateRange: defaultTimeRange,
    facetState: {},
    filterState: [],
  });
  return search;
}
