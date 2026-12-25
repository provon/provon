import { ApiClient } from '$lib/api/client';
import {
  conversationFacetStateToFilterState,
  conversationFacetStateToTraceStatsQuery,
  conversationFilterStateForApi,
} from '../../../../components/conversations/conversation-console.view-model';
import { DEFAULT_CONVERSATION_PAGE_SIZE } from '../../../../components/conversations/conversation-pagination.svelte';
import { normalizeTraceIssueId } from '../../../../components/traces/trace-issue-model';
import { traceSearchTypesForMode } from '$lib/observability/trace-search-scope';
import { getTraceStats, listConversations } from '$lib/api/traces';
import { readTraceQueryState } from '$lib/observability/trace-query-state';
import { encodeFilterState } from '@provon/observability/list-filter';
import type { Load } from '@sveltejs/kit';

import { encodeCustomTimeRange, resolveTimeRange } from '@provon/observability/time-range';

export const load = (async ({ fetch, parent, url, depends }) => {
  depends('provon:sessions');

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
      initialConversationSummaries: [],
      initialConversationPagination: null,
      initialConversationError: null,
      initialTraceStats: null,
      initialTraceStatsError: null,
      scrollMode: 'contained' as const,
    };
  }
  const bounds = resolveTimeRange(dateRange);
  const queryRange = encodeCustomTimeRange(bounds.startMs, bounds.endMs);
  const facetFilters = conversationFacetStateToFilterState(facetState);
  const statsFacet = conversationFacetStateToTraceStatsQuery(facetState);
  const statsFilter = encodeFilterState([...statsFacet.filters, ...filterState]);
  const searchType = query ? traceSearchTypesForMode(searchMode) : undefined;
  const issue = initialIssue === 'all' ? undefined : initialIssue;
  const listParams = {
    search: query || undefined,
    searchType,
    range: queryRange,
    issue,
    ...conversationFilterStateForApi([...facetFilters.filters, ...filterState]),
  };
  const statsParams = {
    query: query || undefined,
    searchType,
    range: queryRange,
    level: statsFacet.level,
    issue,
    ...(statsFilter ? { filter: statsFilter } : {}),
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const [conversationResult, statsResult] = await Promise.all([
    listConversations(client, {
      limit: DEFAULT_CONVERSATION_PAGE_SIZE,
      ...listParams,
    })
      .then((page) => ({ page, error: null }))
      .catch((cause: unknown) => ({
        page: null,
        error: cause instanceof Error ? cause.message : 'Failed to load sessions.',
      })),
    getTraceStats(client, statsParams)
      .then((stats) => ({ stats, error: null }))
      .catch((cause: unknown) => ({
        stats: null,
        error: cause instanceof Error ? cause.message : 'Failed to load session statistics.',
      })),
  ]);

  return {
    initialIssue,
    initialQuery: query,
    initialSearchMode: searchMode,
    initialDateRange: dateRange,
    initialFacetState: facetState,
    initialFilterState: filterState,
    initialConversationSummaries: conversationResult.page?.conversations ?? [],
    initialConversationPagination: conversationResult.page?.pagination ?? null,
    initialConversationError: conversationResult.error,
    initialTraceStats: statsResult.stats,
    initialTraceStatsError: statsResult.error,
    scrollMode: 'contained' as const,
  };
}) satisfies Load<Record<string, string>>;
