<script lang="ts" generics="Row extends { key: string }">
  import { onDestroy, untrack, type Component, type Snippet } from 'svelte';
import { defaultTimeRange } from '@provon/observability/time-range';
import { cn } from '$lib/utils';
import AutoRefreshMenu from '$lib/components/ui/auto-refresh/AutoRefreshMenu.svelte';
import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
import TimeRangeSelect from '$lib/components/ui/time-range-select/TimeRangeSelect.svelte';
import ActionBar from '$lib/components/shell/ActionBar.svelte';
import { Badge } from '$lib/components/ui/badge';
import { Button } from '$lib/components/ui/button';
import { Toggle } from '$lib/components/ui/toggle';
import * as Pagination from '$lib/components/ui/pagination';
import * as Select from '$lib/components/ui/select';
import * as Table from '$lib/components/ui/table';
import { createSvelteTable, FlexRender } from '$lib/components/ui/data-table';
import { getCoreRowModel, type ColumnDef, type ColumnSizingInfoState, type PaginationState } from '@tanstack/table-core';
import Filter from '@lucide/svelte/icons/filter';
import AlignLeftIcon from '@lucide/svelte/icons/align-left';
import CalendarDays from '@lucide/svelte/icons/calendar-days';
import Clock from '@lucide/svelte/icons/clock';
import Coins from '@lucide/svelte/icons/coins';
import Cpu from '@lucide/svelte/icons/cpu';
import Hash from '@lucide/svelte/icons/hash';
import Key from '@lucide/svelte/icons/key';
import MessageSquare from '@lucide/svelte/icons/message-square';
import Route from '@lucide/svelte/icons/route';
import Tag from '@lucide/svelte/icons/tag';
import TypeIcon from '@lucide/svelte/icons/type';
import User from '@lucide/svelte/icons/user';
import { plainValue, rowHeightCellClass } from './cell-renderers';
import { defaultRowHeight } from './row-height-options';
import ColumnsMenu from './ColumnsMenu.svelte';
import RowHeightMenu from './RowHeightMenu.svelte';
import FilterSidebarHost from './FilterSidebarHost.svelte';
import { loadEntityTablePreferences, saveEntityTablePreferences } from './table-preferences';
import type { ColumnSpec, RowHeight, ServerPagination } from './types';

  type IconComponent = Component<{ class?: string; strokeWidth?: number }>;

  const FILTER_TOGGLE_CLASS = [
    'h-8 shrink-0 justify-center gap-1.5 rounded-full px-3.5 text-label font-medium text-muted-foreground shadow-none sm:min-w-[6.25rem]',
    'border-border bg-transparent',
    'hover:bg-muted hover:text-foreground',
    'data-[state=on]:border-transparent data-[state=on]:bg-primary data-[state=on]:text-primary-foreground',
    'data-[state=on]:hover:bg-primary/90 data-[state=on]:hover:text-primary-foreground'
  ].join(' ');

  let {
    rows,
    columns,
    visibleColumnIds = $bindable([]),
    showFilters = $bindable(false),
    query = $bindable(''),
    dateRange = $bindable(defaultTimeRange),
    rowHeight = $bindable<RowHeight>(defaultRowHeight),
    selectedRowKey = null,
    selectedRowKeys = [],
    columnOrderIds = $bindable([]),
    entityLabel = 'entries',
    tablePreferencesKey,
    searchPlaceholder,
    emptyMessage,
    activeFilterCount = 0,
    showSearch = true,
    showDateRange = true,
    showAutoRefresh = true,
    showColumnsMenu = true,
    showRowHeightMenu = true,
    showFilterToggle = true,
    heightMode = 'fill',
    filterTogglePlacement = 'search',
    splitToolbar = false,
    rowActionsSize = 104,
    iconOf = defaultIconOf,
    onRefresh,
    onRowClick,
    onRowKeyDown,
    onToggleRowSelection,
    onToggleAllRowsSelection,
    showToolbar = true,
    leading,
    actions,
    footerActions,
    searchControls,
    rowActions,
    indexContent,
    cellContent,
    sidebar,
    serverPagination = null,
  }: {
    rows: Row[];
    columns: ColumnSpec<Row>[];
    visibleColumnIds?: string[];
    showFilters?: boolean;
    query?: string;
    dateRange?: string;
    rowHeight?: RowHeight;
    selectedRowKey?: string | null;
    selectedRowKeys?: string[];
    columnOrderIds?: string[];
    entityLabel?: string;
    tablePreferencesKey?: string;
    searchPlaceholder?: string;
    emptyMessage?: string;
    activeFilterCount?: number;
    showSearch?: boolean;
    showDateRange?: boolean;
    showAutoRefresh?: boolean;
    showColumnsMenu?: boolean;
    showRowHeightMenu?: boolean;
    showFilterToggle?: boolean;
    heightMode?: 'fill' | 'content';
    filterTogglePlacement?: 'search' | 'actions';
    splitToolbar?: boolean;
    rowActionsSize?: number;
    iconOf?: (id: string) => IconComponent;
    onRefresh?: () => void;
    onRowClick: (row: Row) => void;
    onRowKeyDown?: (event: KeyboardEvent, row: Row) => boolean | void;
    onToggleRowSelection?: (row: Row, selected: boolean) => void;
    onToggleAllRowsSelection?: (selected: boolean) => void;
    showToolbar?: boolean;
    leading?: Snippet;
    actions?: Snippet;
    footerActions?: Snippet;
    searchControls?: Snippet;
    rowActions?: Snippet<[Row]>;
    indexContent?: Snippet<[Row]>;
    cellContent: Snippet<[Row, string, RowHeight]>;
    sidebar?: Snippet;
    serverPagination?: ServerPagination | null;
  } = $props();

  let initializedFilters = false;
  let loadedTablePreferencesKey: string | null = $state(null);

  $effect(() => {
    if (!showToolbar) {
      initializedFilters = true;
      return;
    }

    if (!initializedFilters) {
      const storedVisibility = localStorage.getItem(`provon:filters-visible:${entityLabel}`);
      if (storedVisibility !== null) {
        showFilters = storedVisibility === 'true';
      }
      initializedFilters = true;
    } else {
      localStorage.setItem(`provon:filters-visible:${entityLabel}`, String(showFilters));
    }
  });

  let pagination = $state<PaginationState>({ pageIndex: 0, pageSize: 20 });

  const resolvedSearchPlaceholder = $derived(searchPlaceholder ?? `Search ${entityLabel}...`);
  const resolvedEmptyMessage = $derived(emptyMessage ?? `No ${entityLabel} match your filters.`);
  const resolvedTablePreferencesKey = $derived(tablePreferencesKey ?? entityLabel);
  const visibleColumnIdSet = $derived(new Set(visibleColumnIds));
  const selectedRowKeySet = $derived(new Set(selectedRowKeys));
  const orderedColumns = $derived(resolveOrderedColumns(columns, columnOrderIds));
  const visibleColumns = $derived(orderedColumns.filter((column) => visibleColumnIdSet.has(column.id)));

  const hasRowSelection = $derived(Boolean(onToggleRowSelection));
  const allRowsSelected = $derived(rows.length > 0 && rows.every((row) => selectedRowKeySet.has(row.key)));

  const tableColumns = $derived.by((): ColumnDef<Row>[] => {
    return [
      ...(indexContent
        ? [
            {
              id: '_index',
              header: '#',
              accessorFn: (_, i) => i + 1,
              enableResizing: false,
              size: hasRowSelection ? 56 : 48,
            } as ColumnDef<Row>,
          ]
        : []),
      ...visibleColumns.map((column) => ({
        id: column.id,
        header: column.label,
        accessorKey: column.id,
        meta: { numeric: column.numeric },
        size: column.size ?? (column.id === 'input' || column.id === 'output' ? 300 : 150),
      } as ColumnDef<Row>)),
      ...(rowActions
        ? [
            {
              id: '_actions',
              header: 'Actions',
              enableResizing: false,
              meta: { numeric: true },
              size: rowActionsSize,
            } as ColumnDef<Row>,
          ]
        : []),
    ];
  });

  const activePageIndex = $derived(serverPagination ? serverPagination.page : pagination.pageIndex);
  const totalRows = $derived(serverPagination ? serverPagination.total : rows.length);
  const pageSize = $derived(serverPagination ? serverPagination.pageSize : pagination.pageSize);
  const currentPage = $derived(activePageIndex + 1);
  const pageCount = $derived(totalRows === null ? null : Math.max(1, Math.ceil(totalRows / pageSize)));
  const firstRowIndex = $derived(rows.length > 0 ? activePageIndex * pageSize + 1 : 0);
  const lastRowIndex = $derived(serverPagination
    ? (rows.length > 0 ? activePageIndex * pageSize + rows.length : 0)
    : Math.min(currentPage * pageSize, totalRows ?? 0));
  const paginationLoading = $derived(serverPagination?.loading ?? false);
  const canPreviousPage = $derived(!paginationLoading && activePageIndex > 0);
  const canNextPage = $derived(!paginationLoading && (serverPagination?.hasNextPage ?? (pageCount !== null && activePageIndex < pageCount - 1)));
  const paginatedRows = $derived.by(() => {
    if (serverPagination) return rows;
    const start = pagination.pageIndex * pagination.pageSize;
    return rows.slice(start, start + pagination.pageSize);
  });

  let columnSizingState = $state<Record<string, number>>({});
  let columnSizingInfoState = $state<ColumnSizingInfoState>({
    startOffset: null,
    startSize: null,
    deltaOffset: null,
    deltaPercentage: null,
    isResizingColumn: false,
    columnSizingStart: [],
  });

  const table = createSvelteTable<Row>({
    get data() { return paginatedRows; },
    get columns() { return tableColumns; },
    getCoreRowModel: getCoreRowModel(),
    enableColumnResizing: true,
    columnResizeMode: 'onEnd',
    state: {
      get columnSizing() { return columnSizingState; },
      get columnSizingInfo() { return columnSizingInfoState; }
    },
    onColumnSizingChange: (updater) => {
      if (typeof updater === 'function') {
        columnSizingState = updater(columnSizingState);
      } else {
        columnSizingState = updater;
      }
    },
    onColumnSizingInfoChange: (updater) => {
      if (typeof updater === 'function') {
        columnSizingInfoState = updater(columnSizingInfoState);
      } else {
        columnSizingInfoState = updater;
      }
    }
  });

  const stickyColumnWidth = $derived.by(() => {
    const headers = table.getHeaderGroups()[0]?.headers ?? [];
    const indexHeader = headers.find((h) => h.column.id === '_index' || h.column.id === '_selection');
    return indexHeader?.getSize() ?? 0;
  });

  $effect(() => {
    const preferences = loadEntityTablePreferences(resolvedTablePreferencesKey, columns);
    if (preferences?.visibleColumnIds) visibleColumnIds = preferences.visibleColumnIds;
    if (preferences?.columnOrderIds) columnOrderIds = preferences.columnOrderIds;
    if (preferences?.columnSizing) columnSizingState = preferences.columnSizing;
    if (preferences?.rowHeight) rowHeight = preferences.rowHeight;
    loadedTablePreferencesKey = resolvedTablePreferencesKey;
  });

  $effect(() => {
    if (loadedTablePreferencesKey !== resolvedTablePreferencesKey) return;
    saveEntityTablePreferences(resolvedTablePreferencesKey, columns, {
      visibleColumnIds,
      columnOrderIds: orderedColumns.map((column) => column.id),
      columnSizing: columnSizingState,
      rowHeight,
    });
  });

  $effect(() => {
    // Recompute scroll affordance after data/column changes settle the DOM.
    rows.length;
    visibleColumns.length;
    columnSizingState;
    const frame = window.requestAnimationFrame(() => {
      if (!bodyContainerRef) return;
      canScrollRight =
        bodyContainerRef.scrollLeft + bodyContainerRef.clientWidth <
        bodyContainerRef.scrollWidth - 1;
    });
    return () => window.cancelAnimationFrame(frame);
  });

  let headerContainerRef: HTMLDivElement | null = $state(null);
  let bodyContainerRef: HTMLDivElement | null = $state(null);
  let tableContainerRef: HTMLDivElement | null = $state(null);
  let scrollSyncFrame = 0;
  let tableScrollLeft = $state(0);
  let canScrollRight = $state(false);
  let resizeGuideLeft: number | null = $state(null);
  let isResizeGuideTracking = false;
  let stopResizeGuideTracking: (() => void) | null = null;

  function syncScroll() {
    if (!bodyContainerRef) return;
    tableScrollLeft = bodyContainerRef.scrollLeft;
    canScrollRight =
      bodyContainerRef.scrollLeft + bodyContainerRef.clientWidth <
      bodyContainerRef.scrollWidth - 1;
    if (scrollSyncFrame !== 0) return;
    scrollSyncFrame = window.requestAnimationFrame(() => {
      scrollSyncFrame = 0;
      if (!headerContainerRef || !bodyContainerRef) return;
      headerContainerRef.scrollLeft = bodyContainerRef.scrollLeft;
    });
  }

  onDestroy(() => {
    if (scrollSyncFrame !== 0) window.cancelAnimationFrame(scrollSyncFrame);
    stopResizeGuideTracking?.();
  });

  const resizingColumnId = $derived(columnSizingInfoState.isResizingColumn as string | false);
  const resizeDelta = $derived(columnSizingInfoState.deltaOffset ?? 0);

  $effect(() => {
    if (resizingColumnId) {
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      return () => {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };
    }
  });

  function updateResizeGuideFromClientX(clientX: number): void {
    if (!tableContainerRef) return;
    resizeGuideLeft = clientX - tableContainerRef.getBoundingClientRect().left;
  }

  function showResizeGuideForHandle(target: EventTarget | null): void {
    if (!tableContainerRef || !(target instanceof HTMLElement)) return;
    const containerRect = tableContainerRef.getBoundingClientRect();
    const handleRect = target.getBoundingClientRect();
    resizeGuideLeft = handleRect.left + handleRect.width / 2 - containerRect.left;
  }

  function hideResizeGuideForHandle(): void {
    if (!isResizeGuideTracking) {
      resizeGuideLeft = null;
    }
  }

  function startMouseResizeGuideTracking(event: MouseEvent): void {
    stopResizeGuideTracking?.();
    isResizeGuideTracking = true;
    updateResizeGuideFromClientX(event.clientX);

    const handleMove = (moveEvent: MouseEvent) => updateResizeGuideFromClientX(moveEvent.clientX);
    const stopTracking = () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', stopTracking);
      isResizeGuideTracking = false;
      resizeGuideLeft = null;
      stopResizeGuideTracking = null;
    };

    stopResizeGuideTracking = stopTracking;
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', stopTracking);
  }

  function startTouchResizeGuideTracking(event: TouchEvent): void {
    const touch = event.touches[0];
    if (!touch) return;

    stopResizeGuideTracking?.();
    isResizeGuideTracking = true;
    updateResizeGuideFromClientX(touch.clientX);

    const handleMove = (moveEvent: TouchEvent) => {
      const nextTouch = moveEvent.touches[0];
      if (nextTouch) updateResizeGuideFromClientX(nextTouch.clientX);
    };
    const stopTracking = () => {
      window.removeEventListener('touchmove', handleMove);
      window.removeEventListener('touchend', stopTracking);
      window.removeEventListener('touchcancel', stopTracking);
      isResizeGuideTracking = false;
      resizeGuideLeft = null;
      stopResizeGuideTracking = null;
    };

    stopResizeGuideTracking = stopTracking;
    window.addEventListener('touchmove', handleMove);
    window.addEventListener('touchend', stopTracking);
    window.addEventListener('touchcancel', stopTracking);
  }

  $effect(() => {
    if (serverPagination) return;
    rows.length;
    untrack(() => {
      pagination = { ...pagination, pageIndex: 0 };
    });
  });

  function resolveOrderedColumns<RowValue>(sourceColumns: ColumnSpec<RowValue>[], orderedIds: string[]): ColumnSpec<RowValue>[] {
    const columnById = new Map(sourceColumns.map((column) => [column.id, column]));
    const seen = new Set<string>();
    const resolved: ColumnSpec<RowValue>[] = [];

    for (const columnId of orderedIds) {
      const column = columnById.get(columnId);
      if (!column || seen.has(columnId)) continue;
      resolved.push(column);
      seen.add(columnId);
    }

    for (const column of sourceColumns) {
      if (seen.has(column.id)) continue;
      resolved.push(column);
    }

    return resolved;
  }

  export function captureScroll(): { top: number; left: number } {
    return { top: bodyContainerRef?.scrollTop ?? 0, left: bodyContainerRef?.scrollLeft ?? 0 };
  }

  export function restoreScroll(position: { top: number; left: number }): void {
    bodyContainerRef?.scrollTo({ top: position.top, left: position.left });
    syncScroll();
  }

  export function resetColumnSizing(): void {
    columnSizingState = {};
  }

  function updatePageSize(value: string | undefined): void {
    if (!value) return;
    const nextPageSize = Number.parseInt(value, 10);
    if (!Number.isFinite(nextPageSize)) return;
    if (serverPagination) {
      serverPagination.onPageSizeChange(nextPageSize);
      return;
    }
    pagination = { pageIndex: 0, pageSize: nextPageSize };
  }

  function prevPage(): void {
    if (!canPreviousPage) return;
    if (serverPagination) {
      serverPagination.onPageChange(activePageIndex - 1);
      return;
    }
    pagination = { ...pagination, pageIndex: pagination.pageIndex - 1 };
  }

  function nextPage(): void {
    if (!canNextPage) return;
    if (serverPagination) {
      serverPagination.onPageChange(activePageIndex + 1);
      return;
    }
    pagination = { ...pagination, pageIndex: pagination.pageIndex + 1 };
  }

  function handleRowKey(event: KeyboardEvent, row: Row): void {
    if (onRowKeyDown?.(event, row) === true) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onRowClick(row);
    }
  }

  function toggleRowSelection(row: Row, event: Event): void {
    event.stopPropagation();
    onToggleRowSelection?.(row, (event.currentTarget as HTMLInputElement).checked);
  }

  function toggleAllRowsSelection(event: Event): void {
    onToggleAllRowsSelection?.((event.currentTarget as HTMLInputElement).checked);
  }

  function stopSelectionKey(event: KeyboardEvent): void {
    event.stopPropagation();
  }

  function defaultIconOf(id: string): IconComponent {
    if (
      id === 'scores' ||
      id === 'spans' ||
      id === 'runCount' ||
      id === 'turnCount' ||
      id === 'traceCount' ||
      id === 'conversationCount' ||
      id === 'totalTokens' ||
      id === 'findings' ||
      id === 'judgements' ||
      id === 'attempt'
    ) return Hash as unknown as IconComponent;
    if (id === 'startedAt' || id === 'firstSeen' || id === 'lastSeen') return CalendarDays as unknown as IconComponent;
    if (id === 'latency') return Clock as unknown as IconComponent;
    if (id === 'cost') return Coins as unknown as IconComponent;
    if (id === 'userId' || (id === 'name' && entityLabel === 'users')) return User as unknown as IconComponent;
    if (id === 'conversationId' || (id === 'name' && entityLabel === 'conversations')) return MessageSquare as unknown as IconComponent;
    if (id === 'traceId') return Route as unknown as IconComponent;
    if (id === 'modelId') return Cpu as unknown as IconComponent;
    if (id === 'status' || id === 'environment' || id === 'type' || id === 'tags' || id === 'version' || id === 'promptName') return Tag as unknown as IconComponent;
    if (id === 'input' || id === 'output' || id === 'statusMessage') return AlignLeftIcon as unknown as IconComponent;
    return TypeIcon as unknown as IconComponent;
  }
</script>

{#snippet leadingControls()}
  {#if leading}
    <div class="flex min-w-0 max-w-full shrink-0 items-center gap-2">
      {@render leading()}
    </div>
  {/if}

  {#if showFilterToggle && filterTogglePlacement === 'search'}
    {@render filterToggle()}
  {/if}

  {#if showSearch}
    {#if searchControls}
      <SearchInput
        bind:value={query}
        placeholder={resolvedSearchPlaceholder}
        containerClass={cn(
          "min-w-0 max-w-[20rem] sm:max-w-[22rem]",
          splitToolbar ? "flex-[1_1_12rem]" : "flex-[0_1_20rem]"
        )}
      >
        {#snippet trailing()}
          {@render searchControls()}
        {/snippet}
      </SearchInput>
    {:else}
      <SearchInput
        bind:value={query}
        placeholder={resolvedSearchPlaceholder}
        containerClass={cn(
          "min-w-0 max-w-(--width-truncate) sm:max-w-[18rem]",
          splitToolbar ? "flex-[1_1_12rem]" : "flex-[0_1_16rem]"
        )}
      />
    {/if}
  {/if}
{/snippet}

{#snippet filterToggle()}
  <Toggle
    variant="outline"
    size="sm"
    bind:pressed={showFilters}
    class={FILTER_TOGGLE_CLASS}
    aria-label={showFilters ? 'Hide filters' : 'Show filters'}
    title={showFilters ? 'Hide filters' : 'Show filters'}
  >
    <Filter class="size-3.5" />
    <span class="hidden sm:inline">Filters</span>
    {#if activeFilterCount > 0}
      <Badge variant="secondary" class="h-4 px-1.5 py-0 text-micro font-medium">{activeFilterCount}</Badge>
    {/if}
  </Toggle>
{/snippet}

{#snippet secondaryControls()}
  {@render actions?.()}

  {#if showAutoRefresh}
    <AutoRefreshMenu {onRefresh} />
  {/if}

  {#if showFilterToggle && filterTogglePlacement === 'actions'}
    {@render filterToggle()}
  {/if}

  {#if showColumnsMenu}
    <ColumnsMenu
      {columns}
      bind:visibleColumnIds
      bind:columnOrderIds
      onReset={resetColumnSizing}
    />
  {/if}

  {#if showRowHeightMenu}
    <RowHeightMenu bind:rowHeight />
  {/if}
{/snippet}

<div
  class="flex min-h-0 flex-1 flex-col overflow-hidden bg-card {heightMode === 'fill'
    ? 'h-full'
    : 'h-auto max-h-[calc(100svh-10rem)]'}"
>
  {#if showToolbar}
    <ActionBar variant="default">
    {#if showDateRange}
      <div class="flex min-w-0 shrink-0 items-center">
        <TimeRangeSelect bind:value={dateRange} align="start" />
      </div>
    {/if}

    {#if splitToolbar}
      <div class="flex min-w-0 w-full flex-[1_1_auto] flex-nowrap items-center gap-2">
        <div class="flex min-w-0 flex-1 flex-nowrap items-center justify-start gap-2">
          {@render leadingControls()}
        </div>
        <div class="flex min-w-0 shrink-0 flex-nowrap items-center justify-start gap-2 sm:ml-auto sm:justify-end">
          {@render secondaryControls()}
        </div>
      </div>
    {:else}
      <div class="flex min-w-0 w-full flex-wrap items-center justify-start gap-2 sm:ml-auto sm:w-auto sm:flex-[1_1_auto] sm:justify-end">
        {@render leadingControls()}
        {@render secondaryControls()}
      </div>
    {/if}
  </ActionBar>
  {/if}

  <div
    class="flex min-h-0 min-w-0 flex-col overflow-hidden lg:flex-row {heightMode === 'fill'
      ? 'flex-1'
      : 'flex-none'}"
  >
    {#if sidebar}
      <FilterSidebarHost bind:open={showFilters} {entityLabel}>
        {@render sidebar()}
      </FilterSidebarHost>
    {/if}

    <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
      <div
        bind:this={tableContainerRef}
        class="relative flex min-h-0 flex-col overflow-hidden [&_table]:border-collapse {heightMode ===
        'fill'
          ? 'flex-1'
          : 'flex-none'}"
      >
        <!-- Header container -->
        <div bind:this={headerContainerRef} class="h-9 w-full flex-none shrink-0 overflow-hidden border-b border-border bg-muted/50 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <table class="text-subhead caption-bottom table-fixed" style="width: 100%; min-width: {table.getTotalSize()}px">
            <Table.Header class="[&_tr]:border-b-0">
              {#each table.getHeaderGroups() as headerGroup (headerGroup.id)}
                <Table.Row class="hover:bg-transparent border-b-0">
                  {#each headerGroup.headers as header (header.id)}
                      <Table.Head
                        class="relative h-9 whitespace-nowrap border-r border-border/60 px-3 text-caption font-medium text-muted-foreground last:border-r-0 {
                          header.column.id === '_index' || header.column.id === '_selection'
                            ? 'entity-sticky-header sticky left-0 z-20 text-center'
                            : (header.column.columnDef.meta as { numeric?: boolean } | undefined)?.numeric
                              ? 'bg-transparent text-right'
                              : 'bg-transparent'
                        }"
                      style="width: {header.getSize()}px"
                    >
                      <div class="flex items-center {header.column.id === '_index' || header.column.id === '_selection' ? 'justify-center' : (header.column.columnDef.meta as { numeric?: boolean } | undefined)?.numeric ? 'justify-end' : 'justify-start'} w-full h-full gap-1.5">
                        {#if !header.isPlaceholder}
                          {#if header.column.id === '_index' && hasRowSelection}
                            <input
                              type="checkbox"
                              class="size-4 rounded border-border accent-primary"
                              aria-label={`Select all ${entityLabel}`}
                              checked={allRowsSelected}
                              onchange={toggleAllRowsSelection}
                              onkeydown={stopSelectionKey}
                            />
                          {:else if header.column.id === '_index' && indexContent}
                            <span class="sr-only">Status</span>
                          {:else}
                            {#if header.column.id !== '_index' && header.column.id !== '_actions'}
                              {@const Icon = iconOf(header.column.id)}
                              <Icon class="size-3.5 text-muted-foreground shrink-0" />
                            {/if}
                            <span class="truncate"><FlexRender content={header.column.columnDef.header} context={header.getContext()} /></span>
                          {/if}
                        {/if}
                      </div>
                      {#if header.column.getCanResize()}
                        <!-- svelte-ignore a11y_no_static_element_interactions -->
                        <div
                          onmousedown={(e) => { startMouseResizeGuideTracking(e); header.getResizeHandler()(e); }}
                          ontouchstart={(e) => { startTouchResizeGuideTracking(e); header.getResizeHandler()(e); }}
                          onmouseenter={(event) => showResizeGuideForHandle(event.currentTarget)}
                          onmouseleave={hideResizeGuideForHandle}
                          class="absolute -right-2 top-0 z-10 h-full w-4 cursor-col-resize touch-none select-none"
                          style={header.column.getIsResizing() ? `transform: translateX(${resizeDelta}px)` : ''}
                        >
                          <div class="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-transparent"></div>
                        </div>
                      {/if}
                    </Table.Head>
                  {/each}
                </Table.Row>
              {/each}
            </Table.Header>
          </table>
        </div>
        <!-- Body container -->
        <div
          bind:this={bodyContainerRef}
          onscroll={syncScroll}
          class="w-full overflow-auto bg-card [scrollbar-gutter:stable] {heightMode ===
          'fill'
            ? 'flex-1'
            : 'max-h-[calc(100svh-16rem)]'}"
        >
          <table class="text-subhead caption-bottom table-fixed" style="width: 100%; min-width: {table.getTotalSize()}px">
            <Table.Body>
              {#if table.getRowModel().rows.length === 0}
                <Table.Row class="hover:bg-transparent">
                  <Table.Cell colspan={Math.max(visibleColumns.length + 1 + (rowActions ? 1 : 0), 1)} class="h-48 text-center text-subhead text-muted-foreground">{resolvedEmptyMessage}</Table.Cell>
                </Table.Row>
              {:else}
                {#each table.getRowModel().rows as row, rowIndex (row.id)}
                  <Table.Row
                    class="group cursor-pointer border-b border-border/60 transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-[-2px] {selectedRowKey === row.original.key ? 'bg-foreground/8 hover:bg-foreground/10' : ''}"
                    onclick={() => onRowClick(row.original)}
                    onkeydown={(event) => handleRowKey(event, row.original)}
                    tabindex={0}
                    aria-selected={selectedRowKey === row.original.key}
                  >
                    {#each row.getVisibleCells() as cell (cell.id)}
                      <Table.Cell
                        class="{rowHeightCellClass(rowHeight)} overflow-hidden text-ellipsis border-r border-b border-border/50 px-3 text-body last:border-r-0 {
                          cell.column.id === '_index' || cell.column.id === '_selection'
                            ? `entity-sticky-cell sticky left-0 z-10 text-center ${
                                selectedRowKey === row.original.key
                                  ? 'entity-sticky-cell-selected'
                                  : ''
                              }`
                            : (cell.column.columnDef.meta as { numeric?: boolean } | undefined)?.numeric
                              ? 'text-right'
                              : ''
                        }"
                        style="width: {cell.column.getSize()}px; max-width: {cell.column.getSize()}px;"
                      >
                        {#if cell.column.id === '_index'}
                          {@const isSelected = selectedRowKeySet.has(row.original.key)}
                          {#if hasRowSelection}
                            <div class="flex h-full min-h-6 items-center justify-center">
                              <input
                                type="checkbox"
                                class="size-4 rounded border-border accent-primary"
                                aria-label={`Select ${plainValue(row.original.key)}`}
                                checked={isSelected}
                                onchange={(event) => toggleRowSelection(row.original, event)}
                                onclick={(event) => event.stopPropagation()}
                                onkeydown={stopSelectionKey}
                              />
                            </div>
                          {:else if indexContent}
                            <div class="flex h-full min-h-5 items-center justify-center">
                              {@render indexContent(row.original)}
                            </div>
                          {:else}
                            <span class="inline-flex min-w-5 justify-center font-mono text-label tabular-nums text-muted-foreground">{firstRowIndex + rowIndex}</span>
                          {/if}
                        {:else if cell.column.id === '_actions'}
                          <div
                            class="flex items-center justify-end gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                          >
                            {@render rowActions?.(row.original)}
                          </div>
                        {:else}
                          {@render cellContent(row.original, cell.column.id, rowHeight)}
                        {/if}
                      </Table.Cell>
                    {/each}
                  </Table.Row>
                {/each}
              {/if}
            </Table.Body>
          </table>
        </div>
        <!-- Right edge separator (only when the table is horizontally scrollable) -->
        {#if canScrollRight || tableScrollLeft > 0}
          <div
            class="pointer-events-none absolute inset-y-0 z-20 w-px bg-border/60"
            style="left: {table.getTotalSize() - tableScrollLeft - 1}px"
          ></div>
        {/if}

        <!-- Scroll affordance: left shadow appears after scrolling right -->
        {#if tableScrollLeft > 0}
          <div
            class="pointer-events-none absolute inset-y-0 z-20 w-6 bg-gradient-to-r from-border/50 to-transparent"
            style="left: {stickyColumnWidth}px"
          ></div>
        {/if}

        <!-- Scroll affordance: right shadow appears when more columns are off-screen -->
        {#if canScrollRight}
          <div
            class="pointer-events-none absolute inset-y-0 right-0 z-20 w-6 bg-gradient-to-l from-border/50 to-transparent"
          ></div>
        {/if}

        <!-- Resize indicator line (full-height overlay) -->
        {#if resizeGuideLeft !== null}
          <div
            class="pointer-events-none absolute inset-y-0 z-30 w-px bg-primary/40"
            style="left: {resizeGuideLeft}px"
          ></div>
        {/if}
      </div>

      <div class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border bg-muted/40 px-4 py-2.5 text-subhead text-muted-foreground">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <p class="min-w-0 text-label text-muted-foreground">
            {#if totalRows === null}
              Showing {firstRowIndex}–{lastRowIndex} {entityLabel}
            {:else}
              {firstRowIndex}–{lastRowIndex} of {totalRows} {entityLabel}
            {/if}
            {#if paginationLoading}<span role="status" class="ml-2">Loading…</span>{/if}
          </p>
          {@render footerActions?.()}
        </div>

        <div class="flex flex-wrap items-center justify-end gap-2">
          <Select.Root type="single" value={pageSize.toString()} onValueChange={updatePageSize} disabled={paginationLoading}>
            <Select.Trigger class="!h-7 w-[120px] rounded-md py-1 text-label shadow-none">
              {pageSize} per page
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="10" class="text-label">10 per page</Select.Item>
              <Select.Item value="20" class="text-label">20 per page</Select.Item>
              <Select.Item value="50" class="text-label">50 per page</Select.Item>
              <Select.Item value="100" class="text-label">100 per page</Select.Item>
            </Select.Content>
          </Select.Root>

          <Pagination.Root count={totalRows ?? (currentPage + (canNextPage ? 1 : 0)) * pageSize} perPage={pageSize} page={currentPage} class="mx-0 w-auto justify-end">
            <Pagination.Content class="gap-1">
              <Pagination.Item>
                <Button variant="outline" size="default" class="h-7 rounded-md px-3 text-label font-medium shadow-none" disabled={!canPreviousPage} onclick={prevPage}>Previous</Button>
              </Pagination.Item>
              <Pagination.Item>
                <span class="flex h-7 items-center rounded-md border border-transparent px-2 text-label text-muted-foreground whitespace-nowrap">
                  Page {currentPage}{#if pageCount !== null} of {pageCount}{/if}
                </span>
              </Pagination.Item>
              <Pagination.Item>
                <Button variant="outline" size="default" class="h-7 rounded-md px-3 text-label font-medium shadow-none" disabled={!canNextPage} onclick={nextPage}>Next</Button>
              </Pagination.Item>
            </Pagination.Content>
          </Pagination.Root>
        </div>
      </div>
    </div>
  </div>
</div>

<style>
  /* Sticky cells must paint an opaque layer; alpha utilities let scrolled text bleed through. */
  :global(.entity-sticky-header) {
    background-color: color-mix(in oklab, var(--muted) 50%, var(--card));
  }

  :global(.entity-sticky-cell) {
    background-color: var(--card);
  }

  :global(tr:hover .entity-sticky-cell) {
    background-color: color-mix(in oklab, var(--sidebar-accent) 40%, var(--card));
  }

  :global(.entity-sticky-cell-selected) {
    background-color: color-mix(in oklab, var(--sidebar-accent) 60%, var(--card));
  }

  :global(tr:hover .entity-sticky-cell-selected) {
    background-color: color-mix(in oklab, var(--sidebar-accent) 70%, var(--card));
  }
</style>
