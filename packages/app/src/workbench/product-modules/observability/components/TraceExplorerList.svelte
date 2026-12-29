<script lang="ts">
  import { untrack } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import X from '@lucide/svelte/icons/x';
  import { defaultRowHeight } from '$lib/components/data-views/row-height-options';
  import type { FacetState, RowHeight } from '$lib/components/data-views/types';
  import { completeFilterState, type FilterState } from '@provon/observability/list-filter';
  import SearchModeSelector from '$lib/components/ui/search-mode-selector/SearchModeSelector.svelte';
  import TimeRangeSelect from '$lib/components/ui/time-range-select/TimeRangeSelect.svelte';
  import { consoleTimeRangePresets } from '$lib/preferences/time-range-preference';
  import PageToolbar from '$lib/components/shell/PageToolbar.svelte';
  import ConversationConsole from './conversations/ConversationConsole.svelte';
  import {
    conversationColumns,
    defaultVisibleConversationColumns,
  } from './conversations/conversation-console.view-model';
  import { retentionWindowLimitMs } from '$lib/workspace/retention-window';
  import { traceSearchScopeOptions } from '../client/trace-search-scope-options';
  import type { TraceSearchMode } from '$lib/observability/trace-search-scope';
  import type { ConversationListSource } from '$lib/observability/list-source';
  import type { TraceListItem } from '$lib/api/observability-read-model';
  import type { TraceExplorerListFilters } from '$lib/observability/trace-explorer.svelte';

  type ConversationConsoleHandle = {
    resetColumnSizing: () => void;
  };

  let {
    projectId,
    filters,
    onOpenTrace,
    onOpenUser,
    onClose,
    onFiltersChange = null,
  }: {
    projectId: string;
    filters: TraceExplorerListFilters;
    onOpenTrace: (trace: TraceListItem) => void;
    onOpenUser: (userId: string) => void;
    onClose: () => void;
    onFiltersChange?: ((filters: TraceExplorerListFilters) => void) | null;
  } = $props();

  const issue = untrack(() => filters.issue);
  let query = $state(untrack(() => filters.query));
  let dateRange = $state<string>(untrack(() => filters.dateRange));
  let showFilters = $state(false);
  let rowHeight = $state<RowHeight>(defaultRowHeight);
  let visibleColumnIds = $state<string[]>(defaultVisibleConversationColumns());
  let columnOrderIds = $state<string[]>([]);
  let traceSearchMode = $state<TraceSearchMode>(untrack(() => filters.searchMode));
  let conversationConsoleRef = $state<ConversationConsoleHandle | null>(null);
  let sharedFacetState = $state<FacetState>(untrack(() => filters.facetState));
  let sharedFilterState = $state<FilterState>(untrack(() => filters.filterState));

  const conversationSource: ConversationListSource = { kind: 'remote', scope: { kind: 'project' } };

  const searchPlaceholder = $derived(
    traceSearchScopeOptions.find((option) => option.value === traceSearchMode)?.placeholder ??
      'Search sessions...',
  );
  const activeFilterCount = $derived(
    Object.values(sharedFacetState).reduce((sum, values) => sum + values.length, 0) +
      completeFilterState(sharedFilterState).length,
  );

  $effect(() => {
    const next: TraceExplorerListFilters = {
      query,
      searchMode: traceSearchMode,
      dateRange,
      facetState: sharedFacetState,
      filterState: sharedFilterState,
      issue,
    };
    untrack(() => onFiltersChange?.(next));
  });
</script>

<div class="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden">
  <div class="shrink-0 px-3">
    <PageToolbar
      bind:searchValue={query}
      searchPlaceholder={searchPlaceholder}
      searchAriaLabel="Search sessions"
      initialSearchOpen={Boolean(filters.query)}
      bind:filtersOpen={showFilters}
      {activeFilterCount}
      showActionsSeparator={false}
      columns={conversationColumns}
      bind:visibleColumnIds
      bind:columnOrderIds
      onResetColumns={() => conversationConsoleRef?.resetColumnSizing?.()}
      bind:rowHeight
    >
      {#snippet leading()}
        <span class="min-w-0 truncate text-subhead font-semibold text-foreground">Sessions</span>
      {/snippet}

      {#snippet actionsStart()}
        <TimeRangeSelect
          bind:value={dateRange}
          options={consoleTimeRangePresets}
          remember={{ projectId, view: 'analysis', urlHasExplicitRange: false }}
          align="start"
          maxDurationMs={$retentionWindowLimitMs}
        />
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

      {#snippet primary()}
        <Button
          variant="ghost"
          size="icon"
          class="size-7 shrink-0 text-muted-foreground hover:text-foreground"
          onclick={onClose}
          aria-label="Close sessions"
          title="Close"
        >
          <X class="size-4" />
        </Button>
      {/snippet}
    </PageToolbar>
  </div>

  <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
    <ConversationConsole
      bind:this={conversationConsoleRef}
      {projectId}
      source={conversationSource}
      bind:query
      bind:dateRange
      bind:showFilters
      bind:facetState={sharedFacetState}
      bind:filterState={sharedFilterState}
      bind:rowHeight
      bind:visibleColumnIds
      bind:columnOrderIds
      searchMode={traceSearchMode}
      issue={issue === 'all' ? undefined : issue}
      tablePreferencesKey="observability.trace-explorer.v2"
      framed={false}
      emptyMessage="No sessions match your query and filters."
      {onOpenTrace}
      {onOpenUser}
    />
  </div>
</div>
