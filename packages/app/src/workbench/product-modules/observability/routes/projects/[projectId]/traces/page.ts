import { ApiClient } from '$lib/api/client';
import {
  traceFacetStateToFilterState,
  traceFilterStateForApi,
} from '../../../../components/traces/trace-console.view-model';
import { normalizeTraceIssueId } from '../../../../components/traces/trace-issue-model';
import { traceSearchTypesForMode } from '$lib/observability/trace-search-scope';
import { getTraceStats, listTraces } from '$lib/api/traces';
import { readTraceQueryState } from '$lib/observability/trace-query-state';
import type { Load } from '@sveltejs/kit';

import { encodeCustomTimeRange, resolveTimeRange } from '@provon/observability/time-range';
import { DEFAULT_TRACE_PAGE_SIZE } from '../../../../components/traces/pagination.svelte';

export const load = (async ({ fetch, parent, url, depends }) => {
  depends('provon:traces');

  const { projectId, project } = (await parent()) as {
    projectId: string;
    project: { activatedAt: number | null };
  };
  const { query, searchMode, dateRange, facetState, filterState } = readTraceQueryState(
    url.searchParams,
  );
  const initialIssue = normalizeTraceIssueId(url.searchParams.get('issue'));
  if (project.activatedAt === null) {
    return {
      initialIssue,
      initialQuery: query,
      initialSearchMode: searchMode,
      initialDateRange: dateRange,
      initialFacetState: facetState,
      initialFilterState: filterState,
      initialTraceSummaries: [],
      initialTracePagination: null,
      initialTraceError: null,
      initialTraceStats: null,
      initialTraceStatsError: null,
      scrollMode: 'contained' as const,
    };
  }
  const bounds = resolveTimeRange(dateRange);
  const queryRange = encodeCustomTimeRange(bounds.startMs, bounds.endMs);
  const facetFilters = traceFacetStateToFilterState(facetState);
  const queryParams = {
    query: query || undefined,
    searchType: query ? traceSearchTypesForMode(searchMode) : undefined,
    range: queryRange,
    level: facetFilters.level,
    issue: initialIssue === 'all' ? undefined : initialIssue,
    ...traceFilterStateForApi([...facetFilters.filters, ...filterState]),
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const [traceResult, statsResult] = await Promise.all([
    listTraces(client, {
      limit: DEFAULT_TRACE_PAGE_SIZE,
      ...queryParams,
      issue: initialIssue === 'all' ? undefined : initialIssue,
    })
      .then((page) => ({ page, error: null }))
      .catch((cause: unknown) => ({
        page: null,
        error: cause instanceof Error ? cause.message : 'Failed to load traces.',
      })),
    getTraceStats(client, queryParams)
      .then((stats) => ({ stats, error: null }))
      .catch((cause: unknown) => ({
        stats: null,
        error: cause instanceof Error ? cause.message : 'Failed to load trace statistics.',
      })),
  ]);

  return {
    initialIssue,
    initialQuery: query,
    initialSearchMode: searchMode,
    initialDateRange: dateRange,
    initialFacetState: facetState,
    initialFilterState: filterState,
    initialTraceSummaries: traceResult.page?.traces ?? [],
    initialTracePagination: traceResult.page?.pagination ?? null,
    initialTraceError: traceResult.error,
    initialTraceStats: statsResult.stats,
    initialTraceStatsError: statsResult.error,
    scrollMode: 'contained' as const,
  };
}) satisfies Load<Record<string, string>>;
