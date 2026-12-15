<script lang="ts">
  import { browser } from '$app/environment';
  import { page } from '$app/state';
import { untrack, tick } from 'svelte';
import { defaultRowHeight } from '$lib/components/data-views/row-height-options';
import type { FacetState, RowHeight } from '$lib/components/data-views/types';
import type { FilterState } from '@provon/observability/list-filter';
import SearchModeSelector from '$lib/components/ui/search-mode-selector/SearchModeSelector.svelte';
import TimeRangeSelect from '$lib/components/ui/time-range-select/TimeRangeSelect.svelte';
import { consoleTimeRangePresets, hasExplicitTimeRange } from '$lib/preferences/time-range-preference';
import PageToolbar from '$lib/components/shell/PageToolbar.svelte';
import ToolbarScrollTrack from '$lib/components/shell/ToolbarScrollTrack.svelte';
import VolumeVisibilityToggle from '$lib/components/data-views/VolumeVisibilityToggle.svelte';
import VolumeVisibilityMenuItem from '$lib/components/data-views/VolumeVisibilityMenuItem.svelte';
import { retentionWindowLimitMs } from '$lib/workspace/retention-window';
import PresetViewTabs, {
  type PresetView,
} from '$lib/components/data-views/PresetViewTabs.svelte';
import TraceConsole from './TraceConsole.svelte';
import TraceStatsChart from './TraceStatsChart.svelte';
import {
    defaultVisibleTraceColumns,
    traceFacetStateToFilterState,
    traceFilterStateForApi,
    traceColumns,
  } from './trace-console.view-model';
import {
    traceSearchTypesForMode,
    type TraceSearchMode,
  } from '$lib/observability/trace-search-scope';
import { traceSearchScopeOptions } from '../../client/trace-search-scope-options';
import { patchCurrentUrlSearchParams, setOrDeleteSearchParam } from '$lib/utils/url-query';
import type { TraceStats } from '@provon/observability/trace-summary/read-model';
import type { TraceListItem } from '$lib/api/observability-read-model';
import { defaultTimeRange, normalizeTimeRangeValue } from '@provon/observability/time-range';
import { getTraceStats } from '$lib/api/traces';
import { apiClient } from '$lib/api/browser-client';
import Activity from '@lucide/svelte/icons/activity';
import AlertTriangle from '@lucide/svelte/icons/alert-triangle';
import ShieldCheck from '@lucide/svelte/icons/shield-check';
import { encodeCustomTimeRange, resolveTimeRange } from '@provon/observability/time-range';
import type { TracePageSnapshot } from './pagination.svelte';
import {
    normalizeTraceIssueId,
    traceIssueLabel,
    traceIssueSummaries,
    type TraceIssueId,
  } from './trace-issue-model';
import type { TraceListSource } from '$lib/observability/list-source';
import { writeTraceQueryState } from '$lib/observability/trace-query-state';
import type { ListPagination } from '$lib/api/traces';

  type TraceConsoleHandle = {
    refresh: () => void | Promise<void>;
    resetColumnSizing: () => void;
    capture: () => { pagination: TracePageSnapshot; scroll: { top: number; left: number } };
    restore: (snapshot: { pagination: TracePageSnapshot; scroll: { top: number; left: number } }) => Promise<void>;
  };

  let {
    projectId,
    queriesEnabled = true,
    initialQuery = '',
    initialSearchMode = 'all',
    initialDateRange = defaultTimeRange,
    initialFacetState = {},
    initialFilterState = [],
    initialTraceSummaries = null,
    initialTracePagination = null,
    initialTraceError = null,
    initialTraceStats = null,
    initialTraceStatsError = null,
    initialIssue = 'all',
  }: {
    projectId: string;
    queriesEnabled?: boolean;
    initialQuery?: string;
    initialSearchMode?: TraceSearchMode;
    initialDateRange?: string;
    initialFacetState?: FacetState;
    initialFilterState?: FilterState;
    initialTraceSummaries?: TraceListItem[] | null;
    initialTracePagination?: ListPagination | null;
    initialTraceError?: string | null;
    initialTraceStats?: TraceStats | null;
    initialTraceStatsError?: string | null;
    initialIssue?: TraceIssueId;
  } = $props();

  const client = $derived(apiClient.withProject(projectId));

  let query = $state(untrack(() => initialQuery));
  let dateRange = $state<string>(untrack(() => initialDateRange));
  // A range carried by the URL (deep link / shared link / back-forward) wins
  // over the remembered window.
  const urlHasExplicitRange = $derived(hasExplicitTimeRange(page.url.searchParams));
  let showFilters = $state(untrack(() => initialFilterState.length > 0 || Object.values(initialFacetState).some((values) => values.length > 0)));
  let showTraceVolume = $state(true);
  let rowHeight = $state<RowHeight>(defaultRowHeight);
  let visibleColumnIds = $state<string[]>(defaultVisibleTraceColumns());
  let columnOrderIds = $state<string[]>([]);
  let traceSearchMode = $state<TraceSearchMode>(untrack(() => initialSearchMode));
  let selectedIssue = $state<TraceIssueId>(untrack(() => normalizeTraceIssueId(initialIssue)));
  let traceConsoleRef = $state<TraceConsoleHandle | null>(null);
  let sharedFacetState = $state<FacetState>(untrack(() => initialFacetState));
  let sharedFilterState = $state<FilterState>(untrack(() => initialFilterState));
  let traceStats = $state<TraceStats | null>(untrack(() => initialTraceStats));
  let traceStatsLoading = $state(false);
  let traceStatsError = $state<string | null>(untrack(() => initialTraceStatsError));
  let traceStatsRequestId = 0;
  let traceStatsEffectInitialized = false;
  const issueViews = $derived<PresetView[]>(
    // Keep the last known counts while statistics reload; they no longer
    // depend on the selected issue, so switching views must not blank them.
    traceIssueSummaries(traceStats).map((issue) => ({
      id: issue.id,
      label: issue.shortLabel,
      count: issue.count,
      icon: issueIcon(issue.id),
    })),
  );

  const searchPlaceholder = $derived(
    traceSearchScopeOptions.find((option) => option.value === traceSearchMode)?.placeholder ??
      'Search traces...',
  );
  const traceSource: TraceListSource = $derived.by(() => {
    if (!queriesEnabled) return { kind: 'initialSummaries', summaries: [] };
    if (initialTraceSummaries === null) {
      return { kind: 'remote', scope: { kind: 'project' } };
    }
    return {
      kind: 'initialSummaries',
      summaries: initialTraceSummaries,
      pagination: initialTracePagination ?? undefined,
      scope: { kind: 'project' },
      error: initialTraceError,
    };
  });
  const traceEmptyMessage = $derived(
    selectedIssue === 'all'
      ? 'No traces match your query and filters.'
      : `No ${traceIssueLabel(selectedIssue).toLowerCase()} traces match your query and filters.`,
  );
  const activeFilterCount = $derived(
    Object.values(sharedFacetState).reduce((sum, values) => sum + values.length, 0) +
      sharedFilterState.length,
  );

  $effect(() => {
    if (!browser) return;
    const state = {
      query,
      searchMode: traceSearchMode,
      dateRange,
      facetState: sharedFacetState,
      filterState: sharedFilterState,
    };
    const issue = selectedIssue === 'all' ? null : selectedIssue;
    const timer = window.setTimeout(() => {
      patchCurrentUrlSearchParams((params) => {
        writeTraceQueryState(params, state);
        setOrDeleteSearchParam(params, 'issue', issue);
        // Only strip view on the traces list page; trace detail pages rely on ?view=trajectory.
        if (/\/traces$/.test(page.url.pathname)) {
          params.delete('view');
        }
      });
    }, 120);
    return () => window.clearTimeout(timer);
  });

  $effect(() => {
    if (!browser) return;
    const enabled = queriesEnabled;
    const searchValue = query;
    const mode = traceSearchMode;
    const range = queryRange;
    const facets = sharedFacetState;
    const filters = sharedFilterState;
    selectedIssue;
    if (!traceStatsEffectInitialized) {
      traceStatsEffectInitialized = true;
      return;
    }
    if (!enabled) {
      resetTraceStats();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadTraceStats(searchValue, mode, range, facets, filters);
    }, 250);
    return () => window.clearTimeout(timer);
  });

  function selectIssue(issueId: TraceIssueId): void {
    selectedIssue = issueId;
  }

  function freezeRange(value: string): string {
    const bounds = resolveTimeRange(value);
    return encodeCustomTimeRange(bounds.startMs, bounds.endMs);
  }
  let queryRange = $state(untrack(() => initialTraceStats
    ? encodeCustomTimeRange(initialTraceStats.start_ms, initialTraceStats.end_ms)
    : freezeRange(initialDateRange)));
  let previousDateRange = untrack(() => initialDateRange);
  $effect(() => {
    const range = dateRange;
    if (range === previousDateRange) return;
    previousDateRange = range;
    queryRange = freezeRange(range);
  });

  export function capture() {
    return {
      query, dateRange, queryRange, traceSearchMode, selectedIssue,
      sharedFacetState, sharedFilterState, showFilters, showTraceVolume,
      traceStats, traceStatsError, console: traceConsoleRef?.capture() ?? null,
    };
  }

  export async function restore(state: ReturnType<typeof capture>) {
    query = state.query;
    dateRange = state.dateRange;
    previousDateRange = state.dateRange;
    queryRange = state.queryRange;
    traceSearchMode = state.traceSearchMode;
    selectedIssue = state.selectedIssue;
    sharedFacetState = state.sharedFacetState;
    sharedFilterState = state.sharedFilterState;
    showFilters = state.showFilters;
    showTraceVolume = state.showTraceVolume;
    traceStatsRequestId += 1;
    traceStats = state.traceStats;
    traceStatsError = state.traceStatsError;
    await tick();
    if (state.console) await traceConsoleRef?.restore(state.console);
  }

  function triggerRefresh(): void {
    const nextRange = freezeRange(dateRange);
    if (nextRange === queryRange) {
      void traceConsoleRef?.refresh();
      void loadTraceStats(query, traceSearchMode, queryRange, sharedFacetState, sharedFilterState);
    } else {
      queryRange = nextRange;
    }
  }

  async function loadTraceStats(
    searchValue: string,
    mode: TraceSearchMode,
    range: string,
    facets: FacetState,
    filters: FilterState,
  ): Promise<void> {
    if (!queriesEnabled) {
      resetTraceStats();
      return;
    }
    const requestId = ++traceStatsRequestId;
    traceStatsLoading = true;
    traceStatsError = null;
    try {
      const queryValue = searchValue.trim();
      const facetFilters = traceFacetStateToFilterState(facets);
      const result = await getTraceStats(client, {
        query: queryValue || undefined,
        searchType: queryValue ? traceSearchTypesForMode(mode) : undefined,
        range: normalizeTimeRangeValue(range, defaultTimeRange),
        level: facetFilters.level,
        issue: selectedIssue === 'all' ? undefined : selectedIssue,
        ...traceFilterStateForApi([...facetFilters.filters, ...filters]),
      });
      if (requestId === traceStatsRequestId) traceStats = result;
    } catch (error) {
      if (requestId === traceStatsRequestId) {
        traceStatsError = error instanceof Error ? error.message : 'Failed to load trace statistics.';
      }
    } finally {
      if (requestId === traceStatsRequestId) traceStatsLoading = false;
    }
  }

  function resetTraceStats(): void {
    traceStatsRequestId += 1;
    traceStats = null;
    traceStatsLoading = false;
    traceStatsError = null;
  }

  function issueIcon(issueId: TraceIssueId) {
    if (issueId === 'errors') return AlertTriangle;
    if (issueId === 'guardrails') return ShieldCheck;
    return Activity;
  }
</script>

<div class="flex h-full min-h-0 w-full flex-col gap-6 overflow-hidden">
  <PageToolbar
    bind:searchValue={query}
    searchPlaceholder={searchPlaceholder}
    searchAriaLabel="Search traces"
    initialSearchOpen={Boolean(initialQuery)}
    bind:filtersOpen={showFilters}
    {activeFilterCount}
    showActionsSeparator={false}
    columns={traceColumns}
    bind:visibleColumnIds
    bind:columnOrderIds
    onResetColumns={() => traceConsoleRef?.resetColumnSizing?.()}
    bind:rowHeight
    onRefresh={triggerRefresh}
    refreshAriaLabel="Refresh trace evidence"
    refreshLabel="Refresh trace evidence"
  >
    {#snippet actionsStart()}
      <TimeRangeSelect
        bind:value={dateRange}
        options={consoleTimeRangePresets}
        remember={{ projectId, view: 'analysis', urlHasExplicitRange }}
        align="start"
        maxDurationMs={$retentionWindowLimitMs}
      />
    {/snippet}

    {#snippet leading()}
      <ToolbarScrollTrack>
        <PresetViewTabs
          views={issueViews}
          selectedId={selectedIssue}
          onSelect={(id) => selectIssue(id as TraceIssueId)}
        />
      </ToolbarScrollTrack>
    {/snippet}

    {#snippet searchTrailing()}
      <SearchModeSelector
        bind:value={traceSearchMode}
        ariaLabel="Search content"
        metadataOption={traceSearchScopeOptions[0]!}
        fullTextOptions={traceSearchScopeOptions.slice(1)}
        triggerClass="max-w-[9.5rem]"
      />
    {/snippet}

    {#snippet actions()}
      <VolumeVisibilityToggle bind:show={showTraceVolume} label="trace volume" />
    {/snippet}

    {#snippet menuItems()}
      <VolumeVisibilityMenuItem bind:show={showTraceVolume} label="trace volume" />
    {/snippet}
  </PageToolbar>

  {#if showTraceVolume}
    <div class="shrink-0">
      <TraceStatsChart
        stats={traceStats}
        loading={traceStatsLoading}
        error={traceStatsError}
      />
    </div>
  {/if}

  {#key projectId}
    <TraceConsole
      bind:this={traceConsoleRef}
      {projectId}
      source={traceSource}
      bind:query
      bind:dateRange
      bind:showFilters
      bind:facetState={sharedFacetState}
      bind:filterState={sharedFilterState}
      bind:rowHeight
      bind:visibleColumnIds
      bind:columnOrderIds
      bind:searchMode={traceSearchMode}
      emptyMessage={traceEmptyMessage}
      issue={selectedIssue === 'all' ? undefined : selectedIssue}
      {queryRange}
    />
  {/key}
</div>
