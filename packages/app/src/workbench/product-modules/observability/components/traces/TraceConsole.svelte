<script lang="ts">
  import { onMount, untrack, tick } from 'svelte';
  import { browser } from '$app/environment';
  import { page } from '$app/state';
import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
import ConsoleLayout from '$lib/components/data-views/ConsoleLayout.svelte';
import TraceDetailDrawer from './TraceDetailDrawer.svelte';
import UserDetailDrawer from '../users/UserDetailDrawer.svelte';
import FacetedFilterSidebar from '$lib/components/data-views/FacetedFilterSidebar.svelte';
import EntityDataTable from '$lib/components/data-views/EntityDataTable.svelte';
import JsonHoverPreview from '$lib/components/data-views/JsonHoverPreview.svelte';
import DurationBadge from './DurationBadge.svelte';
import { Button } from '$lib/components/ui/button';
import * as HoverCard from '$lib/components/ui/hover-card';
import Check from '@lucide/svelte/icons/check';
import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
import CircleHelp from '@lucide/svelte/icons/circle-help';
import Copy from '@lucide/svelte/icons/copy';
import MessageSquare from '@lucide/svelte/icons/message-square';
import User from '@lucide/svelte/icons/user';
import XCircle from '@lucide/svelte/icons/x-circle';
import { toast } from 'svelte-sonner';
import {
    cleanText,
    compactNumber,
    hasContent,
    plainValue,
    shortText,
    textPreviewClass,
  } from '$lib/components/data-views/cell-renderers';
import { defaultRowHeight } from '$lib/components/data-views/row-height-options';
import type { ActiveFilterSummary, FacetState, RowHeight } from '$lib/components/data-views/types';
import type { FilterState } from '@provon/observability/list-filter';
import {
    defaultTimeRange,
    normalizeTimeRangeValue,
  } from '@provon/observability/time-range';
import {
    activeFilterCount,
    buildActiveFilterSummaries,
    removeActiveConditionFromState,
    removeActiveFilterFromState,
  } from '$lib/components/data-views/filter-model';
import { formatDate, formatMoney } from '$lib/utils/format';
import {
    applyTraceFilters,
    buildTraceFacets,
    defaultVisibleTraceColumns,
    traceColumns,
    traceFacetStateToFilterState,
    traceFilterColumns,
    traceFilterStateForApi,
    traceConsoleViewState,
    tracesToRows,
    type TraceConsoleRow,
  } from './trace-console.view-model';
import { apiClient } from '$lib/api/browser-client';
import type { ListTracesParams } from '$lib/api/traces';
import { createTracePagination, type TracePageSnapshot } from './pagination.svelte';
import type { TraceIssueFilter } from '@provon/observability/trace-summary/issue-filter';
import type { TraceDetailViewMode } from '$lib/observability/trace-detail-view';
import {
    traceSearchTypesForMode,
    type TraceSearchMode,
  } from '$lib/observability/trace-search-scope';
import type { TraceListItem } from '$lib/api/observability-read-model';
import { userIdForScope, type TraceListSource } from '$lib/observability/list-source';
import { patchCurrentUrlSearchParams } from '$lib/utils/url-query';
import { getGatewayProviderCatalog } from '$lib/api/gateway';
import {
  EMPTY_GATEWAY_PROVIDER_CATALOG,
  type GatewayProviderCatalog,
} from '$lib/gateway/provider-catalog';

  type EntityDataTableHandle = {
    resetColumnSizing: () => void;
    captureScroll: () => { top: number; left: number };
    restoreScroll: (position: { top: number; left: number }) => void;
  };

  let {
    projectId,
    source,
    query = $bindable(''),
    dateRange = $bindable(defaultTimeRange),
    showFilters = $bindable(false),
    facetState = $bindable({}),
    filterState = $bindable([]),
    rowHeight = $bindable<RowHeight>(defaultRowHeight),
    visibleColumnIds = $bindable(defaultVisibleTraceColumns()),
    columnOrderIds = $bindable([]),
    searchMode = $bindable('trace-id'),
    emptyMessage = 'No traces match your filters.',
    issue = undefined,
    queryRange = undefined,
  }: {
    projectId: string;
    source: TraceListSource;
    query?: string;
    dateRange?: string;
    showFilters?: boolean;
    facetState?: FacetState;
    filterState?: FilterState;
    rowHeight?: RowHeight;
    visibleColumnIds?: string[];
    columnOrderIds?: string[];
    searchMode?: TraceSearchMode;
    emptyMessage?: string;
    issue?: TraceIssueFilter;
    queryRange?: string;
  } = $props();

  const client = $derived(apiClient.withProject(projectId));
  const projectSlug = $derived(page.url.pathname.split('/').filter(Boolean)[1] ?? '');

  function openConnectionGuide(): void {
    const trigger = document.getElementById('project-quickstart-trigger');
    if (trigger instanceof HTMLElement) {
      trigger.click();
      return;
    }
    if (projectSlug) {
      window.location.assign(`/projects/${encodeURIComponent(projectSlug)}/api-keys`);
    }
  }

  const pagination = createTracePagination(() => client);
  const traces = $derived(pagination.traces);
  const error = $derived(pagination.error);
  const loading = $derived(pagination.loading);

  let copiedTraceId = $state<string | null>(null);
  let copiedTraceIdTimer: number | null = null;
  let selectedUserId = $state<string | null>(null);
  let activeJsonPreviewKey = $state<string | null>(null);
  let tableRef = $state<EntityDataTableHandle | null>(null);
  let providerCatalog: GatewayProviderCatalog = $state(EMPTY_GATEWAY_PROVIDER_CATALOG);
  // Which view the drawer should open in for this particular open. A row click
  // keeps the stored preference (null); the conversation ID cell asks for
  // Trajectory explicitly.
  let requestedDrawerView = $state<TraceDetailViewMode | null>(null);

  function jsonPreviewKey(row: TraceConsoleRow, columnId: 'input' | 'output'): string {
    return `${row.key}:${columnId}`;
  }

  function setJsonPreviewOpen(key: string, open: boolean): void {
    if (open) {
      activeJsonPreviewKey = key;
      return;
    }
    if (activeJsonPreviewKey === key) activeJsonPreviewKey = null;
  }

  /**
   * Conversation ID cell: open the trace drawer directly in Trajectory view.
   * The row's own trace is the anchor, so no extra lookup is needed — the
   * trajectory loads the whole conversation around it.
   */
  function syncTraceUrl(traceId: string | null): void {
    if (!browser) return;
    patchCurrentUrlSearchParams({ trace: traceId });
  }

  async function openConversationTrajectory(trace: TraceListItem): Promise<void> {
    requestedDrawerView = 'trajectory';
    selectedTrace = trace;
    syncTraceUrl(trace.traceId);
  }

  function openUser(id: string): void {
    selectedUserId = id;
  }

  function closeUser(): void {
    selectedUserId = null;
  }

  function detailCellButtonClass(height: RowHeight): string {
    const spacing: Record<RowHeight, string> = {
      small: '-my-1 min-h-9 py-1',
      medium: '-my-2 min-h-16 py-2',
      large: '-my-2 min-h-28 py-2',
      xlarge: '-my-2.5 min-h-56 py-2.5',
    };
    return [
      '-mx-3 flex w-[calc(100%+1.5rem)] cursor-pointer items-start justify-between gap-2 bg-transparent px-3 text-left text-inherit transition-colors',
      'hover:bg-sidebar-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-[-2px]',
      spacing[height],
    ].join(' ');
  }

  function detailCellListClass(height: RowHeight): string {
    const spacing: Record<RowHeight, string> = {
      small: '-my-1 min-h-9 py-1',
      medium: '-my-2 min-h-16 py-2',
      large: '-my-2 min-h-28 py-2',
      xlarge: '-my-2.5 min-h-56 py-2.5',
    };
    return [
      '-mx-3 flex w-[calc(100%+1.5rem)] flex-wrap content-start items-start gap-1.5 overflow-hidden px-3',
      spacing[height],
    ].join(' ');
  }

  function detailChipButtonClass(): string {
    return [
      'inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md bg-muted px-1.5 py-0.5 text-left text-inherit transition-colors',
      'hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-[-1px]',
    ].join(' ');
  }

  function applySource(nextSource: TraceListSource): void {
    if (nextSource.kind === 'initialSummaries') {
      pagination.hydrate(nextSource.summaries, nextSource.pagination, requestParams(), nextSource.error ?? null);
    }
  }

  untrack(() => applySource(source));
  $effect(() => {
    const nextSource = source;
    untrack(() => applySource(nextSource));
  });

  // The drawer owns its own unified detail session; the console only tracks
  // which trace is open so it can render the drawer and drive prev/next.
  let selectedTrace: TraceListItem | null = $state(null);
  let restoredTraceFromUrl = false;
  let searchEffectInitialized = false;
  let restoreVersion = $state(0);
  let restoredQuerySignature: string | null = null;


  const canLoadRemote = $derived(source.kind === 'remote' || source.scope !== undefined);

  const traceRows = $derived(tracesToRows(traces));
  const facets = $derived(buildTraceFacets(traceRows));

  const visibleRows = $derived(canLoadRemote ? traceRows : applyTraceFilters(traceRows, { query, dateRange, facetState, filterState, facets }));
  // A remote list starts empty before its first request settles. Keep the
  // console on the skeleton until that request finishes so the empty state
  // does not flash before the first page of traces arrives.
  const initializing = $derived(source.kind === 'remote' && !pagination.hasLoaded);

  $effect(() => {
    if (restoredTraceFromUrl || !browser || !pagination.hasLoaded) return;
    restoredTraceFromUrl = true;
    const traceId = page.url.searchParams.get('trace');
    if (!traceId) return;
    const row = traceRows.find((candidate) => candidate.traceId === traceId);
    if (row) openTrace(row.trace);
  });

  const selectedTraceIndex = $derived.by(() => {
    const selectedKey = selectedTrace?.key;
    return selectedKey ? visibleRows.findIndex((row) => row.key === selectedKey) : -1;
  });
  const previousVisibleTrace = $derived(
    selectedTraceIndex > 0 ? visibleRows[selectedTraceIndex - 1]?.trace ?? null : null,
  );
  const nextVisibleTrace = $derived(
    selectedTraceIndex >= 0 && selectedTraceIndex < visibleRows.length - 1
      ? visibleRows[selectedTraceIndex + 1]?.trace ?? null
      : null,
  );

  const activeFilters = $derived(buildActiveFilterSummaries({
    query,
    dateRange,
    facetState,
    facets,
    filterState,
    filterColumns: traceFilterColumns,
  }));
  const hasActiveFilters = $derived(
    activeFilterCount({ query, dateRange, facetState, filterState }) > 0,
  );
  const viewState = $derived(
    traceConsoleViewState({
      loading: loading || initializing,
      traceCount: traces.length,
      showFilters,
      hasActiveFilters: hasActiveFilters || issue !== undefined || error !== null,
    }),
  );
  function requestParams(): Omit<ListTracesParams, 'limit' | 'cursor'> {
    const search = query.trim();
    const structured = traceFacetStateToFilterState(facetState, { fallbackUserId: userIdForScope(source.scope) });
    return {
      query: search || undefined,
      searchType: search ? traceSearchTypesForMode(searchMode) : undefined,
      range: queryRange ?? traceRangeForApi(dateRange),
      level: structured.level,
      issue,
      ...traceFilterStateForApi([...structured.filters, ...filterState]),
    };
  }

  $effect(() => {
    const params = requestParams();
    restoreVersion;
    if (restoredQuerySignature === JSON.stringify(params)) {
      restoredQuerySignature = null;
      return;
    }
    if (!searchEffectInitialized) {
      searchEffectInitialized = true;
      return;
    }
    if (!canLoadRemote) return;
    pagination.invalidate();
    const timeout = window.setTimeout(() => void loadTraceList(params), 300);
    return () => window.clearTimeout(timeout);
  });

  async function loadTraceList(params = requestParams()): Promise<void> {
    await pagination.load(params);
    if (!pagination.error) {
      await tick();
      tableRef?.restoreScroll({ top: 0, left: 0 });
    }
  }

  export async function refresh() {
    if (!canLoadRemote) { applySource(source); return; }
    await loadTraceList();
  }

  export function resetColumnSizing(): void { tableRef?.resetColumnSizing(); }

  export function capture() {
    return { pagination: pagination.capture(), scroll: tableRef?.captureScroll() ?? { top: 0, left: 0 } };
  }

  export async function restore(snapshot: { pagination: TracePageSnapshot; scroll: { top: number; left: number } }) {
    restoredQuerySignature = JSON.stringify(requestParams());
    restoreVersion += 1;
    pagination.restore(snapshot.pagination);
    await tick();
    tableRef?.restoreScroll(snapshot.scroll);
  }

  async function changePage(target: number): Promise<void> {
    if (!canLoadRemote) return;
    await pagination.changePage(target);
    if (!pagination.error) {
      await tick();
      tableRef?.restoreScroll({ top: 0, left: 0 });
    }
  }

  async function changePageSize(size: number): Promise<void> {
    if (!canLoadRemote) return;
    await pagination.changePageSize(size);
    if (!pagination.error) {
      await tick();
      tableRef?.restoreScroll({ top: 0, left: 0 });
    }
  }

  onMount(() => {
    let mounted = true;
    void getGatewayProviderCatalog(client)
      .then((catalog) => {
        if (mounted) providerCatalog = catalog;
      })
      .catch(() => {
        // Provider branding is optional; span rows retain their generic icons on failure.
      });

    if (source.kind === 'remote') {
      void loadTraceList();
    }

    return () => {
      mounted = false;
    };
  });

  function resetFilters(): void {
    query = '';
    searchMode = 'trace-id';
    dateRange = defaultTimeRange;
    facetState = {};
    filterState = [];
  }

  function removeFilter(filter: ActiveFilterSummary): void {
    if (filter.kind === 'search') query = '';
    if (filter.kind === 'date') dateRange = defaultTimeRange;
    if (filter.kind === 'facet') facetState = removeActiveFilterFromState(filter, facetState);
    if (filter.kind === 'condition') filterState = removeActiveConditionFromState(filter, filterState);
  }

  function openTrace(trace: TraceListItem): void {
    requestedDrawerView = null;
    selectedTrace = trace;
    syncTraceUrl(trace.traceId);
  }

  function openPreviousTrace(): void {
    if (!previousVisibleTrace) return;
    openTrace(previousVisibleTrace);
  }

  function openNextTrace(): void {
    if (!nextVisibleTrace) return;
    openTrace(nextVisibleTrace);
  }

  function closeTrace(): void {
    selectedTrace = null;
    syncTraceUrl(null);
  }

  function traceRangeForApi(value: string): ListTracesParams['range'] {
    return normalizeTimeRangeValue(value, defaultTimeRange);
  }

  async function copyTraceId(event: MouseEvent, traceId: string): Promise<void> {
    event.stopPropagation();
    if (!traceId) return;
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Select the trace ID and copy it manually.');
      return;
    }
    try {
      await navigator.clipboard.writeText(traceId);
      copiedTraceId = traceId;
      if (copiedTraceIdTimer) window.clearTimeout(copiedTraceIdTimer);
      copiedTraceIdTimer = window.setTimeout(() => {
        copiedTraceId = null;
        copiedTraceIdTimer = null;
      }, 1200);
    } catch {
      toast.error('Clipboard permission was denied. Select the trace ID and copy it manually.');
    }
  }
</script>

<ConsoleLayout
  state={viewState}
  hasSidebar={showFilters}
  bind:sidebarOpen={showFilters}
  sidebarEntityLabel="traces"
  skeletonRows={12}
  skeletonCols={Math.max(4, visibleColumnIds.length)}
>
  {#snippet sidebar()}
    <FacetedFilterSidebar
      {facets}
      bind:state={facetState}
      {hasActiveFilters}
      {activeFilters}
      onRemoveFilter={removeFilter}
      filterColumns={traceFilterColumns}
      bind:filterState
      {resetFilters}
    />
  {/snippet}

  {#snippet empty()}
    {#if error}
      <EmptyState
        variant="error"
        title="Traces are unavailable"
        description={`The trace request failed: ${error}`}
      />
    {:else}
      <EmptyState
        illustration="traces"
        title="No traces yet"
        description="Connect an agent with hooks or the SDK, or send an API request, to see traces here."
      >
        {#snippet actions()}
          <div class="flex flex-wrap items-center justify-center gap-2">
            <Button type="button" class="h-9 gap-1.5 text-body" onclick={openConnectionGuide}>
              Connect an agent
            </Button>
            <Button
              href={`/projects/${encodeURIComponent(projectSlug)}/api-keys`}
              variant="outline"
              class="h-9 text-body"
            >
              API keys
            </Button>
          </div>
        {/snippet}
      </EmptyState>
    {/if}
  {/snippet}

  <EntityDataTable
    bind:this={tableRef}
    rows={visibleRows}
    columns={traceColumns}
    bind:visibleColumnIds
    bind:columnOrderIds
    bind:rowHeight
    selectedRowKey={selectedTrace?.key ?? null}
    entityLabel="traces"
    tablePreferencesKey="observability.traces"
    {emptyMessage}
    onRowClick={(row: TraceConsoleRow) => openTrace(row.trace)}
    showToolbar={false}
    serverPagination={canLoadRemote ? {
      page: pagination.page,
      pageSize: pagination.pageSize,
      total: null,
      hasNextPage: pagination.nextCursor !== null,
      loading,
      onPageChange: (target) => void changePage(target),
      onPageSizeChange: (size) => void changePageSize(size),
    } : null}
  >
    {#snippet footerActions()}
      {#if error}
        <span role="alert" class="text-label text-destructive">{error}</span>
        <Button variant="outline" size="sm" disabled={loading} onclick={() => void pagination.retry(requestParams())}>Retry</Button>
      {/if}
    {/snippet}

    {#snippet indexContent(row: TraceConsoleRow)}
      {#if row.status === 'ok'}
        <span class="inline-flex size-5 items-center justify-center rounded-full bg-success-muted text-success-muted-foreground" title="OK">
          <CheckCircle2 class="size-3.5" />
        </span>
      {:else if row.status === 'error'}
        <span class="inline-flex size-5 items-center justify-center rounded-full bg-destructive/10 text-destructive" title="Error">
          <XCircle class="size-3.5" />
        </span>
      {:else}
        <span class="inline-flex size-5 items-center justify-center rounded-full bg-muted text-muted-foreground" title="Unknown">
          <CircleHelp class="size-3.5" />
        </span>
      {/if}
    {/snippet}

    {#snippet cellContent(row: TraceConsoleRow, columnId: string, height: RowHeight)}
      {#if columnId === 'startedAt'}
        <span class="block min-w-0 truncate font-mono text-label text-muted-foreground" title={formatDate(row.startedAt)}>{formatDate(row.startedAt)}</span>
      {:else if columnId === 'name'}
        <span class="block min-w-0 truncate text-muted-foreground" title={plainValue(row.name)}>{plainValue(row.name)}</span>
      {:else if columnId === 'traceId'}
        <div class="flex w-full min-w-0 items-center gap-2">
          <code class="min-w-0 truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-label text-muted-foreground" title={row.traceId}>{row.traceId}</code>
          {#if row.traceId}
            <Button
              variant="ghost"
              size="icon-xs"
              class="ml-auto shrink-0 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
              aria-label="Copy trace ID"
              title={copiedTraceId === row.traceId ? 'Copied' : 'Copy trace ID'}
              onclick={(event) => copyTraceId(event, row.traceId)}
            >
              {#if copiedTraceId === row.traceId}
                <Check class="size-3 text-success" />
              {:else}
                <Copy class="size-3" />
              {/if}
            </Button>
          {/if}
        </div>
      {:else if columnId === 'environment'}
        <span class="block min-w-0 truncate text-muted-foreground" title={plainValue(row.environment)}>{plainValue(row.environment)}</span>
      {:else if columnId === 'modelId'}
        <span class="text-muted-foreground truncate block" title={row.modelId}>{plainValue(row.modelId)}</span>
      {:else if columnId === 'provider'}
        <span class="block min-w-0 truncate text-muted-foreground" title={plainValue(row.provider)}>{plainValue(row.provider)}</span>
      {:else if columnId === 'agent'}
        <span class="block min-w-0 truncate text-muted-foreground" title={plainValue(row.agent)}>{plainValue(row.agent)}</span>
      {:else if columnId === 'workflow'}
        <span class="block min-w-0 truncate text-muted-foreground" title={plainValue(row.workflow)}>{plainValue(row.workflow)}</span>
      {:else if columnId === 'input'}
        {#if hasContent(row.input)}
          {@const previewKey = jsonPreviewKey(row, 'input')}
          <HoverCard.Root open={activeJsonPreviewKey === previewKey} onOpenChange={(open) => setJsonPreviewOpen(previewKey, open)} openDelay={150} closeDelay={200}>
            <HoverCard.Trigger class="block min-w-0">
              <span class="text-muted-foreground block {textPreviewClass(height)}">{height === 'small' ? shortText(row.input) : cleanText(row.input)}</span>
            </HoverCard.Trigger>
            <HoverCard.Content align="start" interactOutsideBehavior="defer-otherwise-close" class="max-h-[28rem] w-[min(40rem,calc(100vw-2rem))] overflow-auto rounded-xl border border-border bg-popover p-0 shadow-2xl">
              <JsonHoverPreview value={row.input} />
            </HoverCard.Content>
          </HoverCard.Root>
        {:else}
          <span class="text-muted-foreground block {textPreviewClass(height)}">{height === 'small' ? shortText(row.input) : cleanText(row.input)}</span>
        {/if}
      {:else if columnId === 'output'}
        {#if hasContent(row.output)}
          {@const previewKey = jsonPreviewKey(row, 'output')}
          <HoverCard.Root open={activeJsonPreviewKey === previewKey} onOpenChange={(open) => setJsonPreviewOpen(previewKey, open)} openDelay={150} closeDelay={200}>
            <HoverCard.Trigger class="block min-w-0">
              <span class="text-muted-foreground block {textPreviewClass(height)}">{height === 'small' ? shortText(row.output) : cleanText(row.output)}</span>
            </HoverCard.Trigger>
            <HoverCard.Content align="start" interactOutsideBehavior="defer-otherwise-close" class="max-h-[28rem] w-[min(40rem,calc(100vw-2rem))] overflow-auto rounded-xl border border-border bg-popover p-0 shadow-2xl">
              <JsonHoverPreview value={row.output} />
            </HoverCard.Content>
          </HoverCard.Root>
        {:else}
          <span class="text-muted-foreground block {textPreviewClass(height)}">{height === 'small' ? shortText(row.output) : cleanText(row.output)}</span>
        {/if}
      {:else if columnId === 'latency'}
        <DurationBadge ms={row.latencyMs} />
      {:else if columnId === 'cost'}
        <span class="block min-w-0 truncate font-mono text-label text-muted-foreground" title={formatMoney(row.cost)}>{formatMoney(row.cost)}</span>
      {:else if columnId === 'totalTokens'}
        <span class="block min-w-0 truncate font-mono text-label text-muted-foreground" title={compactNumber(row.totalTokens)}>{compactNumber(row.totalTokens)}</span>
      {:else if columnId === 'inputTokens'}
        <span class="block min-w-0 truncate font-mono text-label text-muted-foreground" title={compactNumber(row.inputTokens)}>{compactNumber(row.inputTokens)}</span>
      {:else if columnId === 'outputTokens'}
        <span class="block min-w-0 truncate font-mono text-label text-muted-foreground" title={compactNumber(row.outputTokens)}>{compactNumber(row.outputTokens)}</span>
      {:else if columnId === 'spans'}
        <span class="block min-w-0 truncate font-mono text-label text-muted-foreground" title={`${row.errorSpanCount > 0 ? `${row.errorSpanCount} errors / ` : ''}${compactNumber(row.spanCount)} spans`}>{row.errorSpanCount > 0 ? `${row.errorSpanCount} errors / ` : ''}{compactNumber(row.spanCount)} spans</span>
      {:else if columnId === 'userId'}
        {#if row.userDetailIds.length === 1}
          {@const userId = row.userDetailIds[0]!}
          <button
            type="button"
            class={detailCellButtonClass(height)}
            aria-label={`Open user details for ${userId}`}
            title="Open user details"
            onclick={(event) => {
              event.stopPropagation();
              openUser(userId);
            }}
            onkeydown={(event) => event.stopPropagation()}
          >
            <code class="min-w-0 truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-label text-muted-foreground" title={userId}>{userId}</code>
            <User class="mt-1 size-3 shrink-0 text-muted-foreground" />
          </button>
        {:else if row.userDetailIds.length > 1}
          <div class={detailCellListClass(height)}>
            {#each row.userDetailIds as userId (userId)}
              <button
                type="button"
                class={detailChipButtonClass()}
                aria-label={`Open user details for ${userId}`}
                title="Open user details"
                onclick={(event) => {
                  event.stopPropagation();
                  openUser(userId);
                }}
                onkeydown={(event) => event.stopPropagation()}
              >
                <code class="min-w-0 truncate font-mono text-label text-muted-foreground" title={userId}>{userId}</code>
                <User class="size-3 shrink-0 text-muted-foreground" />
              </button>
            {/each}
          </div>
        {:else}
          <span class="text-muted-foreground">{plainValue(row.userId)}</span>
        {/if}
      {:else if columnId === 'conversationId'}
        {#if row.conversationDetailIds.length === 1}
          {@const conversationId = row.conversationDetailIds[0]!}
          <button
            type="button"
            class={detailCellButtonClass(height)}
            aria-label={`Open conversation trajectory for ${conversationId}`}
            title="Open conversation trajectory"
            onclick={(event) => {
              event.stopPropagation();
              void openConversationTrajectory(row.trace);
            }}
            onkeydown={(event) => event.stopPropagation()}
          >
            <code class="min-w-0 truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-label text-muted-foreground" title={conversationId}>{conversationId}</code>
            <MessageSquare class="mt-1 size-3 shrink-0 text-muted-foreground" />
          </button>
        {:else if row.conversationDetailIds.length > 1}
          <div class={detailCellListClass(height)}>
            {#each row.conversationDetailIds as conversationId (conversationId)}
              <button
                type="button"
                class={detailChipButtonClass()}
                aria-label={`Open conversation trajectory for ${conversationId}`}
                title="Open conversation trajectory"
                onclick={(event) => {
                  event.stopPropagation();
                  void openConversationTrajectory(row.trace);
                }}
                onkeydown={(event) => event.stopPropagation()}
              >
                <code class="min-w-0 truncate font-mono text-label text-muted-foreground" title={conversationId}>{conversationId}</code>
                <MessageSquare class="size-3 shrink-0 text-muted-foreground" />
              </button>
            {/each}
          </div>
        {:else}
          <span class="text-muted-foreground">{plainValue(row.conversationId)}</span>
        {/if}
      {/if}
    {/snippet}
  </EntityDataTable>
</ConsoleLayout>

{#if selectedTrace}
  <TraceDetailDrawer
    {projectId}
    trace={selectedTrace}
    requestedView={requestedDrawerView}
    {providerCatalog}
    canNavigatePreviousTrace={Boolean(previousVisibleTrace)}
    canNavigateNextTrace={Boolean(nextVisibleTrace)}
    onPreviousTrace={openPreviousTrace}
    onNextTrace={openNextTrace}
    onClose={closeTrace}
  />
{/if}

{#if selectedUserId}
  <UserDetailDrawer
    {projectId}
    userId={selectedUserId}
    onClose={closeUser}
  />
{/if}
