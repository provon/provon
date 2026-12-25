<script lang="ts">
  /**
   * Sessions (conversation) console.
   *
   * One row per conversation. Clicking a row opens the fused
   * trace/conversation detail view in the Trajectory view: a conversation has
   * no trace of its own, so its most recent trace becomes the anchor and the
   * trajectory loads the whole conversation around it. The Tree view of that
 * view shows the span forest of every trace in the conversation.
   */
  import { onMount, tick, untrack } from 'svelte';
  import { page } from '$app/state';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import ConsoleLayout, {
    type ConsoleViewState,
  } from '$lib/components/data-views/ConsoleLayout.svelte';
  import TraceDetailDrawer from '../traces/TraceDetailDrawer.svelte';
  import FacetedFilterSidebar from '$lib/components/data-views/FacetedFilterSidebar.svelte';
  import EntityDataTable from '$lib/components/data-views/EntityDataTable.svelte';
  import JsonHoverPreview from '$lib/components/data-views/JsonHoverPreview.svelte';
  import DurationBadge from '../traces/DurationBadge.svelte';
  import { Button } from '$lib/components/ui/button';
  import * as HoverCard from '$lib/components/ui/hover-card';
  import Check from '@lucide/svelte/icons/check';
  import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
  import CircleHelp from '@lucide/svelte/icons/circle-help';
  import Copy from '@lucide/svelte/icons/copy';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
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
  import type {
    ActiveFilterSummary,
    FacetState,
    RowHeight,
  } from '$lib/components/data-views/types';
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
  import { patchCurrentUrlSearchParams } from '$lib/utils/url-query';
  import {
    applyConversationFilters,
    buildConversationFacets,
    conversationColumns,
    conversationConsoleViewState,
    conversationFacetStateToFilterState,
    conversationFilterColumns,
    conversationFilterStateForApi,
    conversationsToRows,
    defaultVisibleConversationColumns,
    type ConversationConsoleRow,
  } from './conversation-console.view-model';
  import {
    createConversationPagination,
    type ConversationConsoleSnapshot,
  } from './conversation-pagination.svelte';
  import { apiClient } from '$lib/api/browser-client';
  import {
    listConversationTraces,
    type ListConversationsParams,
  } from '$lib/api/traces';
  import { traceListItemAdapter } from '$lib/observability/summary-adapter';
  import type { TraceListItem } from '$lib/api/observability-read-model';
  import { userIdForScope, type ConversationListSource } from '$lib/observability/list-source';
  import type { TraceIssueFilter } from '@provon/observability/trace-summary/issue-filter';
  import {
    traceSearchTypesForMode,
    type TraceSearchMode,
  } from '$lib/observability/trace-search-scope';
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

  const SESSION_DRAWER_PARAM = 'session';

  let {
    projectId,
    source,
    query = $bindable(''),
    dateRange = $bindable(defaultTimeRange),
    showFilters = $bindable(false),
    facetState = $bindable({}),
    filterState = $bindable([]),
    rowHeight = $bindable<RowHeight>(defaultRowHeight),
    visibleColumnIds = $bindable(defaultVisibleConversationColumns()),
    columnOrderIds = $bindable([]),
    searchMode = 'all',
    issue = undefined,
    queryRange = undefined,
    tablePreferencesKey = 'observability.sessions.v2',
    framed = true,
    emptyMessage = 'No sessions match your filters.',
  }: {
    projectId: string;
    source: ConversationListSource;
    query?: string;
    dateRange?: string;
    showFilters?: boolean;
    facetState?: FacetState;
    filterState?: FilterState;
    rowHeight?: RowHeight;
    visibleColumnIds?: string[];
    columnOrderIds?: string[];
    searchMode?: TraceSearchMode;
    issue?: TraceIssueFilter;
    queryRange?: string;
    tablePreferencesKey?: string;
    framed?: boolean;
    emptyMessage?: string;
  } = $props();

  const client = $derived(apiClient.withProject(projectId));
  const pagination = createConversationPagination(() => client);
  const conversations = $derived(pagination.conversations);
  const error = $derived(pagination.error);
  const loading = $derived(pagination.loading);
  const canLoadRemote = $derived(source.kind === 'remote' || source.scope !== undefined);

  let copiedConversationId = $state<string | null>(null);
  let copiedConversationIdTimer: number | null = null;
  let activeJsonPreviewKey = $state<string | null>(null);
  let tableRef = $state<EntityDataTableHandle | null>(null);
  let providerCatalog: GatewayProviderCatalog = $state(EMPTY_GATEWAY_PROVIDER_CATALOG);
  let openingConversationId = $state<string | null>(null);
  let searchEffectInitialized = false;
  let restoreVersion = $state(0);
  let restoredQuerySignature: string | null = null;
  let lastRequestSignature: string | null = null;

  // The drawer owns its own unified detail session; the console only tracks the
  // anchor trace selected for opening.
  let selectedTrace: TraceListItem | null = $state(null);
  const scopedUserId = $derived(userIdForScope(source.scope));

  function applySource(nextSource: ConversationListSource): void {
    if (nextSource.kind === 'initialSummaries') {
      pagination.hydrate(nextSource.summaries, nextSource.pagination, requestParams(), nextSource.error ?? null);
    }
  }

  untrack(() => applySource(source));
  $effect(() => {
    const nextSource = source;
    untrack(() => applySource(nextSource));
  });

  const conversationRows = $derived(conversationsToRows(conversations));
  const facets = $derived(buildConversationFacets(conversationRows));
  // Remote pages are already narrowed by the server query; filtering them again
  // client-side would drop rows matched by span content the row cannot see.
  const visibleRows = $derived(
    canLoadRemote
      ? conversationRows
      : applyConversationFilters(conversationRows, {
          query,
          dateRange,
          facetState,
          filterState,
          facets,
        }),
  );

  const activeFilters = $derived(
    buildActiveFilterSummaries({
      query,
      dateRange,
      facetState,
      facets,
      filterState,
      filterColumns: conversationFilterColumns,
    }),
  );
  const hasActiveFilters = $derived(
    activeFilterCount({ query, dateRange, facetState, filterState }) > 0,
  );
  const hasNarrowingFilters = $derived(activeFilters.length > 0 || issue !== undefined);
  const initializing = $derived(source.kind === 'remote' && !pagination.hasLoaded);
  const viewState = $derived<ConsoleViewState>(
    conversationConsoleViewState({
      loading: loading || initializing,
      conversationCount: conversations.length,
    }),
  );

  function requestParams(): Omit<ListConversationsParams, 'limit' | 'cursor'> {
    const search = query.trim();
    const structured = conversationFacetStateToFilterState(facetState, {
      fallbackUserId: scopedUserId,
    });
    return {
      search: search || undefined,
      searchType: search ? traceSearchTypesForMode(searchMode) : undefined,
      issue,
      ...(scopedUserId ? { userId: scopedUserId } : {}),
      range: conversationRangeForApi(queryRange ?? dateRange),
      ...conversationFilterStateForApi([...structured.filters, ...filterState], {
        fallbackUserId: scopedUserId,
      }),
    };
  }

  $effect(() => {
    const params = requestParams();
    const signature = JSON.stringify(params);
    restoreVersion;
    if (restoredQuerySignature === signature) {
      restoredQuerySignature = null;
      lastRequestSignature = signature;
      return;
    }
    if (!searchEffectInitialized) {
      searchEffectInitialized = true;
      lastRequestSignature = signature;
      return;
    }
    if (!canLoadRemote) return;
    if (signature === lastRequestSignature) return;
    lastRequestSignature = signature;
    pagination.invalidate();
    const timeout = window.setTimeout(() => void loadConversationList(params), 300);
    return () => window.clearTimeout(timeout);
  });

  async function loadConversationList(params = requestParams()): Promise<void> {
    await pagination.load(params);
    if (!pagination.error) {
      await tick();
      tableRef?.restoreScroll({ top: 0, left: 0 });
    }
  }

  export async function refresh(): Promise<void> {
    if (!canLoadRemote) {
      applySource(source);
      return;
    }
    await loadConversationList();
  }

  export function resetColumnSizing(): void {
    tableRef?.resetColumnSizing?.();
  }

  export function capture(): ConversationConsoleSnapshot {
    return {
      pagination: pagination.capture(),
      scroll: tableRef?.captureScroll() ?? { top: 0, left: 0 },
    };
  }

  export async function restore(snapshot: ConversationConsoleSnapshot): Promise<void> {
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
        // Provider branding is optional.
      });

    if (source.kind === 'remote') {
      void loadConversationList();
    }

    const sessionFromUrl = page.url.searchParams.get(SESSION_DRAWER_PARAM)?.trim();
    if (sessionFromUrl) void openConversationById(sessionFromUrl);

    return () => {
      mounted = false;
    };
  });

  function conversationRangeForApi(value: string): ListConversationsParams['range'] {
    return normalizeTimeRangeValue(value, defaultTimeRange);
  }

  function syncSessionParam(conversationId: string | null): void {
    patchCurrentUrlSearchParams({ [SESSION_DRAWER_PARAM]: conversationId });
  }

  /**
   * Opens the fused detail view for a session in Trajectory view.
   *
   * A conversation is not itself a trace, so its most recent trace is fetched
   * and used as the anchor; the trajectory then pages the rest of the
   * conversation around it.
   */
  async function openConversationById(conversationId: string): Promise<void> {
    if (!conversationId || openingConversationId === conversationId) return;
    openingConversationId = conversationId;
    try {
      const res = await listConversationTraces(client, conversationId, { limit: 1 });
      const anchor = res.traces[0];
      if (!anchor) {
        toast.error('This session has no traces to open.');
        syncSessionParam(null);
        return;
      }
      selectedTrace = traceListItemAdapter.fromConversationTrace(anchor);
      syncSessionParam(conversationId);
    } catch (e) {
      toast.error(`Could not open the session: ${(e as Error).message}`);
    } finally {
      if (openingConversationId === conversationId) openingConversationId = null;
    }
  }

  function closeTrace(): void {
    selectedTrace = null;
    syncSessionParam(null);
  }

  function jsonPreviewKey(row: ConversationConsoleRow, columnId: 'input' | 'output'): string {
    return `${row.key}:${columnId}`;
  }

  function setJsonPreviewOpen(key: string, open: boolean): void {
    if (open) {
      activeJsonPreviewKey = key;
      return;
    }
    if (activeJsonPreviewKey === key) activeJsonPreviewKey = null;
  }

  function resetFilters(): void {
    query = '';
    dateRange = defaultTimeRange;
    facetState = {};
    filterState = [];
  }

  function removeFilter(filter: ActiveFilterSummary): void {
    if (filter.kind === 'search') query = '';
    if (filter.kind === 'date') dateRange = defaultTimeRange;
    if (filter.kind === 'facet') facetState = removeActiveFilterFromState(filter, facetState);
    if (filter.kind === 'condition')
      filterState = removeActiveConditionFromState(filter, filterState);
  }

  async function copyConversationId(event: MouseEvent, conversationId: string): Promise<void> {
    event.stopPropagation();
    if (!conversationId) return;
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Select the conversation ID and copy it manually.');
      return;
    }
    try {
      await navigator.clipboard.writeText(conversationId);
      copiedConversationId = conversationId;
      if (copiedConversationIdTimer) window.clearTimeout(copiedConversationIdTimer);
      copiedConversationIdTimer = window.setTimeout(() => {
        copiedConversationId = null;
        copiedConversationIdTimer = null;
      }, 1200);
    } catch {
      toast.error('Clipboard permission was denied. Select the conversation ID and copy it manually.');
    }
  }
</script>

<ConsoleLayout
  state={viewState}
  hasSidebar={showFilters}
  bind:sidebarOpen={showFilters}
  sidebarEntityLabel="sessions"
  skeletonRows={8}
  skeletonCols={4}
  {framed}
>
  {#snippet sidebar()}
    <FacetedFilterSidebar
      {facets}
      bind:state={facetState}
      {hasActiveFilters}
      {activeFilters}
      onRemoveFilter={removeFilter}
      filterColumns={conversationFilterColumns}
      bind:filterState
      {resetFilters}
    />
  {/snippet}

  {#snippet empty()}
    {#if error}
      <EmptyState
        variant="error"
        title="Sessions are unavailable"
        description={`The session request failed: ${error}`}
      >
        {#snippet actions()}
          <Button
            variant="outline"
            size="sm"
            disabled={loading}
            onclick={() => void pagination.retry(requestParams())}
          >
            Retry
          </Button>
        {/snippet}
      </EmptyState>
    {:else}
      <EmptyState
        illustration="traces"
        title={hasNarrowingFilters ? emptyMessage : 'No sessions yet'}
        description={hasNarrowingFilters
          ? 'Adjust the query, filters, or time range to see sessions.'
          : 'Sessions appear once traces carry a conversation ID.'}
      />
    {/if}
  {/snippet}

  <EntityDataTable
    bind:this={tableRef}
    rows={visibleRows}
    columns={conversationColumns}
    bind:visibleColumnIds
    bind:columnOrderIds
    bind:rowHeight
    selectedRowKey={openingConversationId
      ? `conversation:${openingConversationId}`
      : selectedTrace?.conversationId
        ? `conversation:${selectedTrace.conversationId}`
        : null}
    entityLabel="sessions"
    {tablePreferencesKey}
    {emptyMessage}
    onRowClick={(row: ConversationConsoleRow) => void openConversationById(row.conversationId)}
    showToolbar={false}
    serverPagination={canLoadRemote
      ? {
          page: pagination.page,
          pageSize: pagination.pageSize,
          total: null,
          hasNextPage: pagination.nextCursor !== null,
          loading,
          onPageChange: (target) => void changePage(target),
          onPageSizeChange: (size) => void changePageSize(size),
        }
      : null}
  >
    {#snippet indexContent(row: ConversationConsoleRow)}
      {#if row.status === 'error'}
        <span
          class="inline-flex size-5 items-center justify-center rounded-full bg-destructive/10 text-destructive"
          title="Error"
        >
          <XCircle class="size-3.5" />
        </span>
      {:else if row.status === 'ok'}
        <span
          class="inline-flex size-5 items-center justify-center rounded-full bg-success-muted text-success-muted-foreground"
          title="OK"
        >
          <CheckCircle2 class="size-3.5" />
        </span>
      {:else}
        <span
          class="inline-flex size-5 items-center justify-center rounded-full bg-muted text-muted-foreground"
          title="Unknown"
        >
          <CircleHelp class="size-3.5" />
        </span>
      {/if}
    {/snippet}

    {#snippet footerActions()}
      {#if error}
        <span role="alert" class="text-label text-destructive">{error}</span>
        <Button
          variant="outline"
          size="sm"
          class="h-7 rounded-md px-2 text-label shadow-none"
          disabled={loading}
          onclick={() => void pagination.retry(requestParams())}
        >
          Retry
        </Button>
      {/if}
    {/snippet}

    {#snippet cellContent(row: ConversationConsoleRow, columnId: string, height: RowHeight)}
      {#if columnId === 'conversationId'}
        <div class="flex w-full min-w-0 items-center gap-2">
          <code
            class="min-w-0 truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-label text-muted-foreground"
            title={row.conversationId}>{row.conversationId}</code
          >
          {#if openingConversationId === row.conversationId}
            <LoaderCircle
              class="ml-auto size-3.5 shrink-0 animate-spin text-muted-foreground"
              aria-label="Opening session"
            />
          {:else if row.conversationId}
            <Button
              variant="ghost"
              size="icon-xs"
              class="ml-auto shrink-0 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
              aria-label="Copy conversation ID"
              title={copiedConversationId === row.conversationId ? 'Copied' : 'Copy conversation ID'}
              onclick={(event) => copyConversationId(event, row.conversationId)}
            >
              {#if copiedConversationId === row.conversationId}
                <Check class="size-3 text-success" />
              {:else}
                <Copy class="size-3" />
              {/if}
            </Button>
          {/if}
        </div>
      {:else if columnId === 'input'}
        {#if hasContent(row.input)}
          {@const previewKey = jsonPreviewKey(row, 'input')}
          <HoverCard.Root
            open={activeJsonPreviewKey === previewKey}
            onOpenChange={(open) => setJsonPreviewOpen(previewKey, open)}
            openDelay={150}
            closeDelay={200}
          >
            <HoverCard.Trigger class="block min-w-0">
              <span class="text-muted-foreground block {textPreviewClass(height)}"
                >{height === 'small' ? shortText(row.input) : cleanText(row.input)}</span
              >
            </HoverCard.Trigger>
            <HoverCard.Content
              align="start"
              interactOutsideBehavior="defer-otherwise-close"
              class="max-h-[28rem] w-[min(40rem,calc(100vw-2rem))] overflow-auto rounded-xl border border-border bg-popover p-0 shadow-2xl"
            >
              <JsonHoverPreview value={row.input} />
            </HoverCard.Content>
          </HoverCard.Root>
        {:else}
          <span class="text-muted-foreground block {textPreviewClass(height)}"
            >{height === 'small' ? shortText(row.input) : cleanText(row.input)}</span
          >
        {/if}
      {:else if columnId === 'output'}
        {#if hasContent(row.output)}
          {@const previewKey = jsonPreviewKey(row, 'output')}
          <HoverCard.Root
            open={activeJsonPreviewKey === previewKey}
            onOpenChange={(open) => setJsonPreviewOpen(previewKey, open)}
            openDelay={150}
            closeDelay={200}
          >
            <HoverCard.Trigger class="block min-w-0">
              <span class="text-muted-foreground block {textPreviewClass(height)}"
                >{height === 'small' ? shortText(row.output) : cleanText(row.output)}</span
              >
            </HoverCard.Trigger>
            <HoverCard.Content
              align="start"
              interactOutsideBehavior="defer-otherwise-close"
              class="max-h-[28rem] w-[min(40rem,calc(100vw-2rem))] overflow-auto rounded-xl border border-border bg-popover p-0 shadow-2xl"
            >
              <JsonHoverPreview value={row.output} />
            </HoverCard.Content>
          </HoverCard.Root>
        {:else}
          <span class="text-muted-foreground block {textPreviewClass(height)}"
            >{height === 'small' ? shortText(row.output) : cleanText(row.output)}</span
          >
        {/if}
      {:else if columnId === 'startedAt'}
        <span class="whitespace-nowrap font-mono text-label text-muted-foreground"
          >{formatDate(row.startedAt)}</span
        >
      {:else if columnId === 'finishedAt'}
        <span class="whitespace-nowrap font-mono text-label text-muted-foreground"
          >{row.finishedAt === null ? '—' : formatDate(row.finishedAt)}</span
        >
      {:else if columnId === 'latency'}
        <DurationBadge ms={row.latencyMs} />
      {:else if columnId === 'traceCount'}
        <span class="font-mono text-label text-muted-foreground"
          >{compactNumber(row.traceCount)}</span
        >
      {:else if columnId === 'modelId'}
        <span class="block truncate text-muted-foreground" title={row.modelId}
          >{plainValue(row.modelId)}</span
        >
      {:else if columnId === 'cost'}
        <span class="font-mono text-label text-muted-foreground">{formatMoney(row.cost)}</span>
      {:else if columnId === 'totalTokens'}
        <span class="font-mono text-label text-muted-foreground"
          >{compactNumber(row.totalTokens)}</span
        >
      {:else if columnId === 'inputTokens'}
        <span class="font-mono text-label text-muted-foreground"
          >{compactNumber(row.inputTokens)}</span
        >
      {:else if columnId === 'outputTokens'}
        <span class="font-mono text-label text-muted-foreground"
          >{compactNumber(row.outputTokens)}</span
        >
      {:else if columnId === 'spans'}
        <span class="font-mono text-label text-muted-foreground"
          >{row.errorSpanCount > 0 ? `${row.errorSpanCount} errors / ` : ''}{compactNumber(
            row.spanCount,
          )} spans</span
        >
      {:else if columnId === 'userId'}
        <span class="block truncate text-muted-foreground" title={row.userId}
          >{plainValue(row.userId)}</span
        >
      {/if}
    {/snippet}
  </EntityDataTable>
</ConsoleLayout>

{#if selectedTrace}
  <TraceDetailDrawer
    {projectId}
    trace={selectedTrace}
    requestedView="trajectory"
    {providerCatalog}
    onClose={closeTrace}
  />
{/if}
