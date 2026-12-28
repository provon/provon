<script lang="ts">
  import { untrack } from 'svelte';
  import { page } from '$app/state';
  import { replaceState } from '$app/navigation';
  import { apiClient } from '$lib/api/browser-client';
  import {
    createMemory,
    deleteMemory,
    listAllMemories,
    type MemoryKind,
    type MemoryRecord,
  } from '$lib/api/memories';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Textarea } from '$lib/components/ui/textarea';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import * as Dialog from '$lib/components/ui/dialog';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import EntityDataTable from '$lib/components/data-views/EntityDataTable.svelte';
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import MemoryDetail from './MemoryDetail.svelte';
  import PageToolbar from '$lib/components/shell/PageToolbar.svelte';
  import ToolbarChip from '$lib/components/shell/ToolbarChip.svelte';
  import ToolbarScrollTrack from '$lib/components/shell/ToolbarScrollTrack.svelte';
  import PresetViewTabs, { type PresetView } from '$lib/components/data-views/PresetViewTabs.svelte';
  import ConsoleLayout, { type ConsoleViewState } from '$lib/components/data-views/ConsoleLayout.svelte';
  import FacetedFilterSidebar from '$lib/components/data-views/FacetedFilterSidebar.svelte';
  import type { ColumnSpec, FacetState, FilterOption } from '$lib/components/data-views/types';
  import {
    buildActiveFilterSummaries,
    removeActiveFilterFromState,
  } from '$lib/components/data-views/filter-model';
  import { formatDate } from '$lib/utils/format';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { MEMORY_KINDS, MEMORY_STATUS_LABELS } from '@provon/memory';
  import Brain from '@lucide/svelte/icons/brain';
  import CalendarPlus from '@lucide/svelte/icons/calendar-plus';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Clock from '@lucide/svelte/icons/clock';
  import Plus from '@lucide/svelte/icons/plus';
  import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
  import Tag from '@lucide/svelte/icons/tag';
  import Tags from '@lucide/svelte/icons/tags';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Type from '@lucide/svelte/icons/type';
  import X from '@lucide/svelte/icons/x';
  import { toast } from 'svelte-sonner';
  import {
    applyMemoryConsole,
    countByStatus,
    kindFacetRows,
    parseStatusTab,
    statusCountBaseRows,
    statusUrlValue,
    type MemoryConsoleState,
    type MemoryStatusTab,
  } from './memory-grouping';
  import {
    memoryKindBadgeVariant,
    memoryKindLabel,
    memoryPreview,
  } from './memory-view-model';

  let {
    projectId,
    initialMemories = [],
    initialError = null,
  }: {
    projectId: string;
    initialMemories?: MemoryRecord[];
    initialError?: string | null;
  } = $props();

  type MemoryRow = MemoryRecord & { key: string };

  const columns: ColumnSpec<MemoryRow>[] = [
    { id: 'content', label: 'Memory', defaultVisible: true, size: 340 },
    { id: 'title', label: 'Title', defaultVisible: true, size: 180 },
    { id: 'topics', label: 'Topics', defaultVisible: true, size: 190 },
    { id: 'kind', label: 'Kind', defaultVisible: true, size: 160 },
    { id: 'updatedAt', label: 'Updated', defaultVisible: true, size: 140 },
    { id: 'createdAt', label: 'Created', defaultVisible: false, size: 140 },
  ];

  function columnIcon(columnId: string) {
    if (columnId === 'content') return Brain;
    if (columnId === 'title') return Type;
    if (columnId === 'topics') return Tags;
    if (columnId === 'kind') return Tag;
    if (columnId === 'updatedAt') return Clock;
    if (columnId === 'createdAt') return CalendarPlus;
    return Brain;
  }

  const initialParams = new URLSearchParams(page.url.searchParams);
  const KIND_FACET_ID = 'kind';

  let memories = $state<MemoryRecord[]>(untrack(() => initialMemories));
  let loadError = $state<string | null>(untrack(() => initialError));
  let refreshing = $state(false);
  let searchText = $state(untrack(() => initialParams.get('q') ?? ''));
  let statusTab = $state<MemoryStatusTab>(untrack(() => parseStatusTab(initialParams)));
  let facetState = $state<FacetState>({});
  let showFilters = $state(false);
  let visibleColumnIds = $state(columns.filter((column) => column.defaultVisible).map((column) => column.id));
  let columnOrderIds = $state(columns.map((column) => column.id));
  let selectedRowKeys = $state<string[]>([]);
  let bulkDeleteOpen = $state(false);
  let bulkDeleting = $state(false);
  let drawerMemory = $state<MemoryRecord | null>(null);

  let createOpen = $state(false);
  let creating = $state(false);
  let createKind = $state<MemoryKind>('project_convention');
  let createTitle = $state('');
  let createContent = $state('');
  let createError = $state('');

  const consoleFilters = $derived<MemoryConsoleState>({
    query: searchText,
    status: statusTab,
    kind: facetState[KIND_FACET_ID] ?? [],
  });

  // Tab counts are faceted by search + rail filters, excluding status itself.
  const countBaseRows = $derived(statusCountBaseRows(memories, consoleFilters));
  const statusCounts = $derived(countByStatus(countBaseRows));

  const statusViews = $derived<PresetView[]>([
    { id: 'active', label: MEMORY_STATUS_LABELS.active, count: statusCounts.active },
    { id: 'archived', label: MEMORY_STATUS_LABELS.archived, count: statusCounts.archived },
  ]);

  const kindRows = $derived(kindFacetRows(memories, consoleFilters));
  const kindOptions = $derived.by<FilterOption[]>(() => {
    const selected = facetState[KIND_FACET_ID] ?? [];
    const counts = new Map<string, number>();
    for (const memory of kindRows) {
      counts.set(memory.kind, (counts.get(memory.kind) ?? 0) + 1);
    }
    return MEMORY_KINDS.map((kind) => ({
      value: kind,
      label: memoryKindLabel(kind),
      count: counts.get(kind) ?? 0,
    })).filter((option) => option.count > 0 || selected.includes(option.value));
  });

  const filterFacets = $derived([{ id: KIND_FACET_ID, title: 'Kind', options: kindOptions }]);

  const activeFilterCount = $derived(facetState[KIND_FACET_ID]?.length ?? 0);

  const activeFilters = $derived(
    buildActiveFilterSummaries({
      query: '',
      facetState,
      facets: filterFacets,
      includeDateRange: false,
    }),
  );

  const visible = $derived(applyMemoryConsole(memories, consoleFilters));

  // EntityDataTable requires every row to carry a stable `key`.
  const memoryRows = $derived<MemoryRow[]>(visible.map((memory) => ({ ...memory, key: memory.id })));

  const consoleState = $derived<ConsoleViewState>(
    loadError && memories.length === 0 ? 'empty' : visible.length === 0 ? 'empty' : 'data',
  );

  const hasSearchOrFacetFilters = $derived(Boolean(searchText.trim()) || activeFilterCount > 0);
  const isArchivedTab = $derived(statusTab === 'archived');

  const selectedMemories = $derived(memories.filter((memory) => selectedRowKeys.includes(memory.id)));

  function toggleRowSelection(row: MemoryRow, selected: boolean): void {
    selectedRowKeys = selected
      ? [...new Set([...selectedRowKeys, row.key])]
      : selectedRowKeys.filter((key) => key !== row.key);
  }

  function toggleAllRowsSelection(selected: boolean): void {
    const visibleKeys = memoryRows.map((row) => row.key);
    selectedRowKeys = selected
      ? [...new Set([...selectedRowKeys, ...visibleKeys])]
      : selectedRowKeys.filter((key) => !visibleKeys.includes(key));
  }

  function clearSelection(): void {
    selectedRowKeys = [];
  }

  // Sync query + status tab from the URL (deep links / back-forward). Local
  // state reads are untracked so this effect subscribes only to the URL:
  // otherwise a click would re-run it against the not-yet-updated URL and
  // revert the tab before the push effect writes the new URL.
  $effect(() => {
    const params = new URLSearchParams(page.url.searchParams);
    const urlQuery = params.get('q') ?? '';
    const urlStatus = parseStatusTab(params);
    const current = untrack(() => ({ query: searchText, status: statusTab }));
    if (urlQuery !== current.query) searchText = urlQuery;
    if (urlStatus !== current.status) statusTab = urlStatus;
  });

  // Push local query + status tab to the URL only when the owned params differ,
  // which keeps the two effects from echoing each other.
  const URL_KEYS = ['q', 'status'];
  $effect(() => {
    const current = new URLSearchParams(page.url.searchParams);
    const desired = new URLSearchParams();
    if (searchText.trim()) desired.set('q', searchText);
    const statusValue = statusUrlValue(statusTab);
    if (statusValue) desired.set('status', statusValue);

    const differs = URL_KEYS.some((key) => (current.get(key) ?? '') !== (desired.get(key) ?? ''));
    if (!differs) return;

    const next = new URLSearchParams();
    for (const [key, value] of current) {
      if (!URL_KEYS.includes(key)) next.append(key, value);
    }
    for (const [key, value] of desired) next.set(key, value);
    replaceState(`${page.url.pathname}?${next.toString()}`, {});
  });

  function selectStatus(id: string): void {
    statusTab = id as MemoryStatusTab;
  }

  function clearStatusScope(): void {
    statusTab = 'active';
  }

  function clearAllFilters(): void {
    searchText = '';
    facetState = {};
  }

  function removeActiveFilter(filter: Parameters<typeof removeActiveFilterFromState>[0]): void {
    facetState = removeActiveFilterFromState(filter, facetState);
  }

  async function refresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    try {
      memories = await listAllMemories(apiClient.withProject(projectId));
      loadError = null;
    } catch (cause) {
      loadError = cause instanceof Error ? cause.message : 'Failed to reload memories.';
      toast.error('Failed to refresh Memory', {
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      refreshing = false;
    }
  }

  function openMemory(memory: MemoryRecord): void {
    drawerMemory = memory;
  }

  function closeDrawer(): void {
    drawerMemory = null;
  }

  function handleDrawerDeleted(memoryId: string): void {
    memories = memories.filter((entry) => entry.id !== memoryId);
    selectedRowKeys = selectedRowKeys.filter((key) => key !== memoryId);
  }

  function handleDrawerUpdated(updated: MemoryRecord): void {
    const index = memories.findIndex((entry) => entry.id === updated.id);
    if (index >= 0) memories[index] = updated;
    drawerMemory = updated;
  }

  function openCreateDialog(): void {
    createKind = 'project_convention';
    createTitle = '';
    createContent = '';
    createError = '';
    createOpen = true;
  }

  async function submitCreate(): Promise<void> {
    if (creating) return;
    const content = createContent.trim();
    if (content.length < 8) {
      createError = 'Content must be at least 8 characters.';
      return;
    }
    creating = true;
    createError = '';
    try {
      await createMemory(apiClient.withProject(projectId), {
        kind: createKind,
        content,
        title: createTitle.trim() ? createTitle.trim() : null,
      });
      createOpen = false;
      toast.success('Memory added');
      await refresh();
    } catch (cause) {
      createError = cause instanceof Error ? cause.message : 'Failed to add memory.';
    } finally {
      creating = false;
    }
  }

  async function deleteSelected(): Promise<void> {
    const targets = selectedMemories;
    const count = targets.length;
    if (count === 0 || bulkDeleting) return;
    bulkDeleting = true;
    try {
      const results = await Promise.allSettled(
        targets.map((memory) => deleteMemory(apiClient.withProject(projectId), memory.id)),
      );
      const fulfilledIds = new Set(
        targets.filter((_, index) => results[index]?.status === 'fulfilled').map((memory) => memory.id),
      );
      const failed = count - fulfilledIds.size;
      memories = memories.filter((entry) => !fulfilledIds.has(entry.id));
      selectedRowKeys = selectedRowKeys.filter((key) => !fulfilledIds.has(key));
      bulkDeleteOpen = false;
      if (failed === 0) {
        toast.success(`${count} ${count === 1 ? 'memory' : 'memories'} deleted`);
      } else {
        toast.error(`${fulfilledIds.size} deleted, ${failed} failed`, {
          description: 'Some memories could not be deleted. They remain selected for retry.',
        });
      }
    } finally {
      bulkDeleting = false;
    }
  }

  function formatRelativeTime(timestamp: number): string {
    const deltaSeconds = Math.round((timestamp - Date.now()) / 1000);
    const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
    const ranges = [
      { unit: 'year' as const, seconds: 31_536_000 },
      { unit: 'month' as const, seconds: 2_592_000 },
      { unit: 'week' as const, seconds: 604_800 },
      { unit: 'day' as const, seconds: 86_400 },
      { unit: 'hour' as const, seconds: 3_600 },
      { unit: 'minute' as const, seconds: 60 },
    ];
    for (const range of ranges) {
      if (Math.abs(deltaSeconds) >= range.seconds) {
        return formatter.format(Math.round(deltaSeconds / range.seconds), range.unit);
      }
    }
    return formatter.format(deltaSeconds, 'second');
  }
</script>

<div class="flex h-full min-h-0 w-full flex-col gap-6 overflow-hidden">
  <PageToolbar
    bind:searchValue={searchText}
    searchPlaceholder="Search memory..."
    searchAriaLabel="Search memory"
    bind:filtersOpen={showFilters}
    {activeFilterCount}
    {columns}
    bind:visibleColumnIds
    bind:columnOrderIds
    showActionsSeparator={false}
  >
    {#snippet leading()}
      <ToolbarScrollTrack>
        <PresetViewTabs
          views={statusViews}
          selectedId={statusTab}
          onSelect={selectStatus}
          label="Filter memories by status"
        />
      </ToolbarScrollTrack>
    {/snippet}

    {#snippet actions()}
      <ToolbarChip
        label="Extraction rules"
        priority="normal"
        fitContent
        href={workspaceProjectRoutes.rules(projectId, { family: 'memories' })}
        class="mr-1 shrink-0"
      >
        {#snippet icon()}
          <SlidersHorizontal class="size-3.5" />
        {/snippet}
      </ToolbarChip>
      <Button size="sm" class="h-7 shrink-0 gap-1.5 text-label" onclick={openCreateDialog}>
        <Plus class="size-3.5" />
        New memory
      </Button>
    {/snippet}
  </PageToolbar>

  <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
    <ConsoleLayout
      state={consoleState}
      hasSidebar={showFilters}
      bind:sidebarOpen={showFilters}
      sidebarEntityLabel="memory"
    >
      {#snippet sidebar()}
        <FacetedFilterSidebar
          facets={filterFacets}
          bind:state={facetState}
          hasActiveFilters={activeFilterCount > 0}
          {activeFilters}
          onRemoveFilter={removeActiveFilter}
          resetFilters={clearAllFilters}
        />
      {/snippet}

      {#snippet empty()}
        {#if loadError && memories.length === 0}
          <EmptyState
            variant="error"
            title="Memory is unavailable"
            description={loadError}
          >
            {#snippet actions()}
              <Button variant="outline" size="sm" onclick={() => void refresh()}>Retry</Button>
            {/snippet}
          </EmptyState>
        {:else if memories.length === 0}
          <EmptyState
            illustration="generic"
            title="No memory yet"
            description="Enable the Memory extraction rule and settle a conversation, or add a statement your team wants every agent to know."
          >
            {#snippet actions()}
              <Button size="sm" onclick={openCreateDialog}>
                <Plus class="size-3.5" />
                New memory
              </Button>
              <Button
                variant="outline"
                size="sm"
                href={workspaceProjectRoutes.rules(projectId, { family: 'memories' })}
              >
                <SlidersHorizontal class="size-3.5" />
                Configure extraction rules
              </Button>
            {/snippet}
          </EmptyState>
        {:else if hasSearchOrFacetFilters}
          <EmptyState
            illustration="search"
            title="No memory matches these filters"
            description="Clear the search or filter facets to see every memory."
          >
            {#snippet actions()}
              <Button variant="outline" size="sm" onclick={clearAllFilters}>Clear filters</Button>
            {/snippet}
          </EmptyState>
        {:else if isArchivedTab}
          <EmptyState
            illustration="generic"
            title="No archived memories"
            description="Memories you archive stay here for review and stop feeding agents. Restore them anytime."
          >
            {#snippet actions()}
              <Button variant="outline" size="sm" onclick={clearStatusScope}>View active memories</Button>
            {/snippet}
          </EmptyState>
        {:else}
          <EmptyState
            illustration="generic"
            title="No active memories"
            description="Enable the Memory extraction rule and settle a conversation, or add a statement your team wants every agent to know."
          />
        {/if}
      {/snippet}

      <EntityDataTable
        rows={memoryRows}
        {columns}
        iconOf={columnIcon}
        bind:visibleColumnIds
        bind:columnOrderIds
        entityLabel="memories"
        tablePreferencesKey="project.memory.console.v2"
        showToolbar={false}
        heightMode="fill"
        showFilterToggle={false}
        showColumnsMenu={false}
        showRowHeightMenu={false}
        showSearch={false}
        showDateRange={false}
        showAutoRefresh={false}
        {selectedRowKeys}
        onRowClick={openMemory}
        onToggleRowSelection={toggleRowSelection}
        onToggleAllRowsSelection={toggleAllRowsSelection}
      >
        {#snippet indexContent()}
          <span
            class="inline-flex size-5 items-center justify-center rounded-full bg-muted text-muted-foreground"
          >
            <Brain class="size-3" />
          </span>
        {/snippet}

        {#snippet cellContent(memory: MemoryRow, columnId: string)}
          {#if columnId === 'content'}
            <span
              class="block truncate text-label font-medium text-foreground"
              title={memory.content}
            >
              {memory.content}
            </span>
          {:else if columnId === 'title'}
            {#if memory.title?.trim()}
              <span class="block truncate text-label text-muted-foreground" title={memory.title}>
                {memory.title}
              </span>
            {:else}
              <span class="text-caption text-muted-foreground">—</span>
            {/if}
          {:else if columnId === 'topics'}
            {#if memory.topics.length === 0}
              <span class="text-caption text-muted-foreground">—</span>
            {:else}
              <span
                class="flex min-w-0 items-center gap-1 overflow-hidden"
                title={memory.topics.join(', ')}
              >
                {#each memory.topics.slice(0, 2) as topic (topic)}
                  <span
                    class="shrink-0 rounded-full bg-muted px-2 py-0.5 text-micro text-muted-foreground"
                  >
                    {topic}
                  </span>
                {/each}
                {#if memory.topics.length > 2}
                  <span class="shrink-0 text-micro tabular-nums text-muted-foreground">
                    +{memory.topics.length - 2}
                  </span>
                {/if}
              </span>
            {/if}
          {:else if columnId === 'kind'}
            <Badge variant={memoryKindBadgeVariant(memory.kind)}>
              {memoryKindLabel(memory.kind)}
            </Badge>
          {:else if columnId === 'updatedAt' || columnId === 'createdAt'}
            {@const timestamp = columnId === 'updatedAt' ? memory.updatedAt : memory.createdAt}
            <Tooltip.Provider delayDuration={200}>
              <Tooltip.Root>
                <Tooltip.Trigger>
                  {#snippet child({ props })}
                    <span
                      {...props}
                      class="inline-flex w-full min-w-0 items-center gap-1 text-label text-muted-foreground"
                    >
                      {#if columnId === 'updatedAt'}
                        <Clock class="size-3 shrink-0 opacity-70" />
                      {:else}
                        <CalendarPlus class="size-3 shrink-0 opacity-70" />
                      {/if}
                      <span class="truncate">{formatRelativeTime(timestamp)}</span>
                    </span>
                  {/snippet}
                </Tooltip.Trigger>
                <Tooltip.Content side="top" class="text-caption">
                  {columnId === 'updatedAt' ? 'Updated' : 'Created'} · {formatDate(timestamp)}
                </Tooltip.Content>
              </Tooltip.Root>
            </Tooltip.Provider>
          {/if}
        {/snippet}
      </EntityDataTable>
    </ConsoleLayout>
  </div>

  {#if selectedRowKeys.length > 0}
    <div
      role="toolbar"
      aria-label="Bulk actions"
      class="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-0.5 whitespace-nowrap rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/5"
    >
      <span class="flex items-center gap-1.5 rounded-md bg-muted px-2.5 py-1 text-label font-semibold tabular-nums">
        <Check class="size-3.5 text-primary" />
        {selectedRowKeys.length} selected
      </span>
      <span class="mx-1 h-4 w-px bg-border"></span>
      <Button
        variant="ghost"
        size="sm"
        class="h-7 gap-1.5 rounded-lg text-label hover:bg-destructive/10 hover:text-destructive"
        onclick={() => (bulkDeleteOpen = true)}
      >
        <Trash2 class="size-3.5" /> Delete
      </Button>
      <span class="mx-1 h-4 w-px bg-border"></span>
      <button
        type="button"
        class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        onclick={clearSelection}
        aria-label="Clear selection"
      >
        <X class="size-3.5" />
      </button>
    </div>
  {/if}
</div>

{#if drawerMemory}
  <ResizableDetailDrawer
    onClose={closeDrawer}
    initialWidth={640}
    minWidth={480}
    hideCloseButton
    initialFocus="content"
    resizeHandleLabel="Resize memory detail drawer"
  >
    <MemoryDetail
      embedded
      projectId={projectId}
      initialMemory={drawerMemory}
      onClose={closeDrawer}
      onDeleted={handleDrawerDeleted}
      onUpdated={handleDrawerUpdated}
    />
  </ResizableDetailDrawer>
{/if}

<AlertDialog.Root bind:open={bulkDeleteOpen}>
  <AlertDialog.Content class="rounded-md border-border">
    <AlertDialog.Header>
      <AlertDialog.Title>Delete {selectedMemories.length} {selectedMemories.length === 1 ? 'memory' : 'memories'}?</AlertDialog.Title>
      <AlertDialog.Description>
        This permanently deletes the selected memories for everyone on the project. This cannot be
        undone.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <div class="max-h-48 overflow-y-auto rounded-lg border border-border bg-muted/40 p-3">
      {#each selectedMemories as memory (memory.id)}
        <div class="flex items-center gap-2 py-1 text-label">
          <Check class="size-3.5 shrink-0 text-muted-foreground" />
          <span class="min-w-0 truncate">{memory.title?.trim() || memoryPreview(memory, 80)}</span>
        </div>
      {/each}
    </div>
    <AlertDialog.Footer>
      <AlertDialog.Cancel disabled={bulkDeleting}>Cancel</AlertDialog.Cancel>
      <Button
        variant="destructive"
        disabled={bulkDeleting}
        onclick={() => void deleteSelected()}
      >
        {bulkDeleting ? 'Deleting…' : 'Delete selected'}
      </Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>

<Dialog.Root bind:open={createOpen} onOpenChange={(open) => (createOpen = open)}>
  <Dialog.Content class="w-[min(560px,calc(100vw-32px))] max-w-none">
    <Dialog.Header>
      <Dialog.Title>New memory</Dialog.Title>
      <Dialog.Description>
        Add a durable statement every teammate and agent on this project can reuse.
      </Dialog.Description>
    </Dialog.Header>
    <div class="grid gap-3">
      <div class="grid gap-1.5">
        <Label for="new-memory-kind">Kind</Label>
        <div class="relative">
          <select
            id="new-memory-kind"
            class="h-8 w-full cursor-pointer appearance-none rounded-md border border-border/70 bg-background px-2 pr-7 text-label text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
            bind:value={createKind}
          >
            {#each MEMORY_KINDS as kind (kind)}
              <option value={kind}>{memoryKindLabel(kind)}</option>
            {/each}
          </select>
          <ChevronDown
            class="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
        </div>
      </div>
      <div class="grid gap-1.5">
        <Label for="new-memory-title">Title</Label>
        <Input
          id="new-memory-title"
          maxlength={160}
          bind:value={createTitle}
          placeholder="Optional short title"
        />
      </div>
      <div class="grid gap-1.5">
        <Label for="new-memory-content">Memory statement</Label>
        <Textarea
          id="new-memory-content"
          rows={5}
          maxlength={1000}
          bind:value={createContent}
          placeholder="A concise, self-contained statement an agent can act on."
        />
      </div>
      {#if createError}
        <p class="m-0 text-caption text-destructive">{createError}</p>
      {/if}
    </div>
    <div class="flex items-center justify-end gap-1.5">
      <Button
        variant="ghost"
        size="sm"
        class="h-7 text-label text-muted-foreground"
        disabled={creating}
        onclick={() => (createOpen = false)}
      >
        Cancel
      </Button>
      <Button size="sm" class="h-7 text-label" disabled={creating} onclick={() => void submitCreate()}>
        {creating ? 'Adding…' : 'Add memory'}
      </Button>
    </div>
  </Dialog.Content>
</Dialog.Root>
