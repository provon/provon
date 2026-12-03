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
  import { onMount, untrack } from 'svelte';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import TableConsoleSkeleton from '$lib/components/data-views/TableConsoleSkeleton.svelte';
  import TraceDetailDrawer from '../traces/TraceDetailDrawer.svelte';
  import FacetedFilterSidebar from '$lib/components/data-views/FacetedFilterSidebar.svelte';
  import EntityDataTable from '$lib/components/data-views/EntityDataTable.svelte';
  import DurationBadge from '../traces/DurationBadge.svelte';
  import { Button } from '$lib/components/ui/button';
  import Check from '@lucide/svelte/icons/check';
  import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
  import CircleHelp from '@lucide/svelte/icons/circle-help';
  import Copy from '@lucide/svelte/icons/copy';
  import XCircle from '@lucide/svelte/icons/x-circle';
  import { toast } from 'svelte-sonner';
  import { compactNumber, plainValue } from '$lib/components/data-views/cell-renderers';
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
  import {
    applyConversationFilters,
    buildConversationFacets,
    conversationColumns,
    conversationFacetStateToFilterState,
    conversationFilterColumns,
    conversationFilterStateForApi,
    conversationsToRows,
    defaultVisibleConversationColumns,
    type ConversationConsoleRow,
  } from './conversation-console.view-model';
  import { apiClient } from '$lib/api/browser-client';
  import {
    listConversations,
    listConversationTraces,
    type ListConversationsParams,
    type ListPagination,
  } from '$lib/api/traces';
  import { traceListItemAdapter } from '$lib/observability/summary-adapter';
  import type { ConversationListItem, TraceListItem } from '$lib/api/observability-read-model';
  import { userIdForScope, type ConversationListSource } from '$lib/observability/list-source';
  import { getGatewayProviderCatalog } from '$lib/api/gateway';
  import {
    EMPTY_GATEWAY_PROVIDER_CATALOG,
    type GatewayProviderCatalog,
  } from '$lib/gateway/provider-catalog';

  type EntityDataTableHandle = {
    resetColumnSizing: () => void;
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
    visibleColumnIds = $bindable(defaultVisibleConversationColumns()),
    columnOrderIds = $bindable([]),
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
    emptyMessage?: string;
  } = $props();

  const CONVERSATION_LIST_PAGE_SIZE = 100;

  const client = $derived(apiClient.withProject(projectId));

  let conversations: ConversationListItem[] = $state([]);
  let error: string | null = $state(null);
  let pageError: string | null = $state(null);
  let loading = $state(true);
  let loadingMore = $state(false);
  let nextCursor: string | null = $state(null);
  let copiedConversationId = $state<string | null>(null);
  let copiedConversationIdTimer: number | null = null;
  let tableRef = $state<EntityDataTableHandle | null>(null);
  let providerCatalog: GatewayProviderCatalog = $state(EMPTY_GATEWAY_PROVIDER_CATALOG);
  let openingConversationId = $state<string | null>(null);

  // The drawer owns its own unified detail session; the console only tracks the
  // anchor trace selected for opening.
  let selectedTrace: TraceListItem | null = $state(null);
  const scopedUserId = $derived(userIdForScope(source.scope));

  let listRequestId = 0;
  let searchEffectInitialized = false;

  const conversationRows = $derived(conversationsToRows(conversations));
  const facets = $derived(buildConversationFacets(conversationRows));
  const visibleRows = $derived(
    applyConversationFilters(conversationRows, {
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

  $effect(() => {
    const searchValue = query;
    const range = dateRange;
    const facetsSnapshot = facetState;
    const typedFilters = filterState;
    if (!searchEffectInitialized) {
      searchEffectInitialized = true;
      return;
    }

    const timeout = window.setTimeout(() => {
      void loadConversationList({ searchValue, range, facetsSnapshot, typedFilters });
    }, 300);

    return () => window.clearTimeout(timeout);
  });

  export async function refresh(): Promise<void> {
    await loadConversationList({
      searchValue: query,
      range: dateRange,
      facetsSnapshot: facetState,
      typedFilters: filterState,
    });
  }

  export function resetColumnSizing(): void {
    tableRef?.resetColumnSizing?.();
  }

  async function loadMoreConversations(): Promise<void> {
    if (nextCursor === null || loadingMore) return;
    await loadConversationList({
      searchValue: query,
      range: dateRange,
      facetsSnapshot: facetState,
      typedFilters: filterState,
      cursor: nextCursor,
      append: true,
    });
  }

  async function loadConversationList(options: {
    searchValue: string;
    range?: string;
    facetsSnapshot?: FacetState;
    typedFilters?: FilterState;
    cursor?: string | null;
    append?: boolean;
  }): Promise<void> {
    const {
      searchValue,
      range = dateRange,
      facetsSnapshot = facetState,
      typedFilters = filterState,
      cursor = null,
      append = false,
    } = options;
    const requestId = ++listRequestId;
    try {
      if (append) {
        pageError = null;
        loadingMore = true;
      } else {
        error = null;
        pageError = null;
        loading = true;
        nextCursor = null;
      }
      const trimmedSearch = searchValue.trim();
      const structuredFacetFilters = conversationFacetStateToFilterState(facetsSnapshot, {
        fallbackUserId: scopedUserId,
      });
      const res = await listConversations(client, {
        limit: CONVERSATION_LIST_PAGE_SIZE,
        cursor,
        search: trimmedSearch.length > 0 ? trimmedSearch : undefined,
        ...(scopedUserId ? { userId: scopedUserId } : {}),
        range: conversationRangeForApi(range),
        ...conversationFilterStateForApi([...structuredFacetFilters.filters, ...typedFilters], {
          fallbackUserId: scopedUserId,
        }),
      });
      if (requestId === listRequestId) {
        conversations = append
          ? mergeConversations(conversations, res.conversations)
          : res.conversations;
        nextCursor = readNextCursor(res.pagination);
      }
    } catch (e) {
      if (requestId === listRequestId) {
        if (append) pageError = (e as Error).message;
        else error = (e as Error).message;
      }
    } finally {
      if (requestId === listRequestId) {
        loading = false;
        loadingMore = false;
      }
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

    void loadConversationList({ searchValue: untrack(() => query) });

    return () => {
      mounted = false;
    };
  });

  function readNextCursor(pagination: ListPagination | undefined): string | null {
    return typeof pagination?.nextCursor === 'string' && pagination.nextCursor.length > 0
      ? pagination.nextCursor
      : null;
  }

  function mergeConversations(
    current: readonly ConversationListItem[],
    next: readonly ConversationListItem[],
  ): ConversationListItem[] {
    const merged = new Map(current.map((conversation) => [conversation.key, conversation]));
    for (const conversation of next) merged.set(conversation.key, conversation);
    return [...merged.values()];
  }

  function conversationRangeForApi(value: string): ListConversationsParams['range'] {
    return normalizeTimeRangeValue(value, defaultTimeRange);
  }

  /**
   * Opens the fused detail view for a session in Trajectory view.
   *
   * A conversation is not itself a trace, so its most recent trace is fetched
   * and used as the anchor; the trajectory then pages the rest of the
   * conversation around it.
   */
  async function openConversation(row: ConversationConsoleRow): Promise<void> {
    const conversationId = row.conversationId;
    if (!conversationId || openingConversationId === conversationId) return;
    openingConversationId = conversationId;
    try {
      const res = await listConversationTraces(client, conversationId, { limit: 1 });
      const anchor = res.traces[0];
      if (!anchor) {
        toast.error('This session has no traces to open.');
        return;
      }
      selectedTrace = traceListItemAdapter.fromConversationTrace(anchor);
    } catch (e) {
      toast.error(`Could not open the session: ${(e as Error).message}`);
    } finally {
      if (openingConversationId === conversationId) openingConversationId = null;
    }
  }

  function closeTrace(): void {
    selectedTrace = null;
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

{#if loading}
  <TableConsoleSkeleton hasSidebar={showFilters} rows={8} cols={4} />
{:else if error}
  <EmptyState
    variant="error"
    title="Sessions are unavailable"
    description={`The session request failed: ${error}`}
  />
{:else if conversations.length === 0}
  <EmptyState
    illustration="traces"
    title="No sessions yet"
    description="Sessions appear once traces carry a conversation ID."
  />
{:else}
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

  <EntityDataTable
    bind:this={tableRef}
    rows={visibleRows}
    columns={conversationColumns}
    bind:visibleColumnIds
    bind:columnOrderIds
    bind:showFilters
    bind:rowHeight
    selectedRowKey={selectedTrace?.conversationId
      ? `conversation:${selectedTrace.conversationId}`
      : null}
    entityLabel="sessions"
    tablePreferencesKey="observability.sessions"
    {emptyMessage}
    {indexContent}
    onRowClick={(row: ConversationConsoleRow) => openConversation(row)}
    showToolbar={false}
  >
    {#snippet sidebar()}
      {#if showFilters}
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
      {/if}
    {/snippet}

    {#snippet footerActions()}
      {#if pageError}
        <span class="text-label text-destructive">{pageError}</span>
      {/if}
      {#if nextCursor !== null}
        <Button
          variant="outline"
          size="sm"
          class="h-7 rounded-md px-2 text-label shadow-none"
          disabled={loadingMore}
          onclick={loadMoreConversations}
        >
          {loadingMore ? 'Loading more...' : 'Load more'}
        </Button>
      {/if}
    {/snippet}

    {#snippet cellContent(row: ConversationConsoleRow, columnId: string)}
      {#if columnId === 'conversationId'}
        <div class="flex w-full min-w-0 items-center gap-2">
          <code
            class="min-w-0 truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-label text-muted-foreground"
            title={row.conversationId}>{row.conversationId}</code
          >
          {#if row.conversationId}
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

  {#if selectedTrace}
    <TraceDetailDrawer
      {projectId}
      trace={selectedTrace}
      requestedView="trajectory"
      {providerCatalog}
      onClose={closeTrace}
    />
  {/if}
{/if}
