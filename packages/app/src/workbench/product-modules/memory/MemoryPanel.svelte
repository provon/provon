<script lang="ts">
  import { apiClient } from '$lib/api/browser-client';
  import {
    createMemory,
    deleteMemory,
    type MemoryRecord,
  } from '$lib/api/memories';
  import { Button } from '$lib/components/ui/button';
  import { Label } from '$lib/components/ui/label';
  import { Textarea } from '$lib/components/ui/textarea';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import * as Dialog from '$lib/components/ui/dialog';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import EntityDataTable from '$lib/components/data-views/EntityDataTable.svelte';
  import PageToolbar from '$lib/components/shell/PageToolbar.svelte';
  import PrimaryAction from '$lib/components/shell/PrimaryAction.svelte';
  import ToolbarChip from '$lib/components/shell/ToolbarChip.svelte';
  import ToolbarScrollTrack from '$lib/components/shell/ToolbarScrollTrack.svelte';
  import PresetViewTabs, { type PresetView } from '$lib/components/data-views/PresetViewTabs.svelte';
  import ConsoleLayout, { type ConsoleViewState } from '$lib/components/data-views/ConsoleLayout.svelte';
  import type { ColumnSpec } from '$lib/components/data-views/types';
  import { formatDate } from '$lib/utils/format';
  import { MEMORY_STATUS_LABELS } from '@provon/memory';
  import Brain from '@lucide/svelte/icons/brain';
  import CalendarPlus from '@lucide/svelte/icons/calendar-plus';
  import Check from '@lucide/svelte/icons/check';
  import Clock from '@lucide/svelte/icons/clock';
  import Plus from '@lucide/svelte/icons/plus';
  import Tags from '@lucide/svelte/icons/tags';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import X from '@lucide/svelte/icons/x';
  import { toast } from 'svelte-sonner';
  import {
    applyMemoryConsole,
    countByStatus,
    statusCountBaseRows,
    type MemoryConsoleState,
    type MemoryStatusTab,
  } from './memory-grouping';
  import { memoryPreview } from './memory-view-model';
  import MemoryDetail from './MemoryDetail.svelte';
  import type { MemoryPanelData } from './memory-panel-data';

  let {
    data,
    query = $bindable(''),
    status = $bindable<MemoryStatusTab>('active'),
    onReload,
    onOpenExtractionRules,
  }: {
    data: MemoryPanelData;
    query?: string;
    status?: MemoryStatusTab;
    onReload: () => Promise<void>;
    onOpenExtractionRules: () => void;
  } = $props();

  type MemoryRow = MemoryRecord & { key: string };

  const columns: ColumnSpec<MemoryRow>[] = [
    { id: 'content', label: 'Memory', defaultVisible: true, size: 340 },
    { id: 'topics', label: 'Topics', defaultVisible: true, size: 190 },
    { id: 'updatedAt', label: 'Updated', defaultVisible: true, size: 140 },
    { id: 'createdAt', label: 'Created', defaultVisible: false, size: 140 },
  ];

  function columnIcon(columnId: string) {
    if (columnId === 'content') return Brain;
    if (columnId === 'topics') return Tags;
    if (columnId === 'updatedAt') return Clock;
    if (columnId === 'createdAt') return CalendarPlus;
    return Brain;
  }

  const organizationId = $derived(data.organizationId);
  const memories = $derived(data.memories);

  let visibleColumnIds = $state(columns.filter((column) => column.defaultVisible).map((column) => column.id));
  let columnOrderIds = $state(columns.map((column) => column.id));
  let selectedRowKeys = $state<string[]>([]);
  let bulkDeleteOpen = $state(false);
  let bulkDeleting = $state(false);
  let activeMemoryId = $state<string | null>(null);

  let createOpen = $state(false);
  let creating = $state(false);
  let createContent = $state('');
  let createError = $state('');

  const consoleFilters = $derived<MemoryConsoleState>({
    query,
    status,
  });

  // Tab counts are faceted by search, excluding status itself.
  const countBaseRows = $derived(statusCountBaseRows(memories, consoleFilters));
  const statusCounts = $derived(countByStatus(countBaseRows));

  const statusViews = $derived<PresetView[]>([
    { id: 'active', label: MEMORY_STATUS_LABELS.active, count: statusCounts.active },
    { id: 'archived', label: MEMORY_STATUS_LABELS.archived, count: statusCounts.archived },
  ]);

  const visible = $derived(applyMemoryConsole(memories, consoleFilters));

  // EntityDataTable requires every row to carry a stable `key`.
  const memoryRows = $derived<MemoryRow[]>(visible.map((memory) => ({ ...memory, key: memory.id })));

  const consoleState = $derived<ConsoleViewState>(visible.length === 0 ? 'empty' : 'data');

  const hasSearchQuery = $derived(Boolean(query.trim()));
  const isArchivedTab = $derived(status === 'archived');

  const selectedMemories = $derived(memories.filter((memory) => selectedRowKeys.includes(memory.id)));
  const activeMemory = $derived(
    activeMemoryId ? (memories.find((memory) => memory.id === activeMemoryId) ?? null) : null,
  );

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

  function selectStatus(id: string): void {
    status = id as MemoryStatusTab;
  }

  function clearStatusScope(): void {
    status = 'active';
  }

  function clearSearch(): void {
    query = '';
  }

  function openMemory(memory: MemoryRecord): void {
    activeMemoryId = memory.id;
  }

  function closeDetail(): void {
    activeMemoryId = null;
  }

  function handleDetailDeleted(memoryId: string): void {
    selectedRowKeys = selectedRowKeys.filter((key) => key !== memoryId);
    activeMemoryId = null;
    void onReload();
  }

  function handleDetailUpdated(): void {
    void onReload();
  }

  function openCreateDialog(): void {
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
      await createMemory(apiClient.withOrganization(organizationId), { content });
      createOpen = false;
      toast.success('Memory added');
      await onReload();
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
        targets.map((memory) => deleteMemory(apiClient.withOrganization(organizationId), memory.id)),
      );
      const fulfilledIds = new Set(
        targets.filter((_, index) => results[index]?.status === 'fulfilled').map((memory) => memory.id),
      );
      const failed = count - fulfilledIds.size;
      selectedRowKeys = selectedRowKeys.filter((key) => !fulfilledIds.has(key));
      bulkDeleteOpen = false;
      if (failed === 0) {
        toast.success(`${count} ${count === 1 ? 'memory' : 'memories'} deleted`);
      } else {
        toast.error(`${fulfilledIds.size} deleted, ${failed} failed`, {
          description: 'Some memories could not be deleted. They remain selected for retry.',
        });
      }
      await onReload();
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

<div class="flex min-h-0 flex-1 flex-col gap-4">
  <PageToolbar
    bind:searchValue={query}
    searchPlaceholder="Search memory..."
    searchAriaLabel="Search memory"
    showFiltersToggle={false}
    {columns}
    bind:visibleColumnIds
    bind:columnOrderIds
    showActionsSeparator={false}
  >
    {#snippet leading()}
      <ToolbarScrollTrack>
        <PresetViewTabs
          views={statusViews}
          selectedId={status}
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
        onclick={onOpenExtractionRules}
        class="mr-1 shrink-0"
      >
        {#snippet icon()}
          <Brain class="size-3.5" />
        {/snippet}
      </ToolbarChip>
    {/snippet}

    {#snippet primary()}
      <PrimaryAction onclick={openCreateDialog}>
        <Plus class="size-3.5" />
        New memory
      </PrimaryAction>
    {/snippet}
  </PageToolbar>

  {#if selectedRowKeys.length > 0}
    <div
      role="toolbar"
      aria-label="Bulk actions"
      class="flex shrink-0 flex-wrap items-center gap-0.5 whitespace-nowrap rounded-xl border border-border bg-muted/40 p-1 text-foreground"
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

  <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
    <ConsoleLayout state={consoleState}>
      {#snippet empty()}
        {#if memories.length === 0}
          <EmptyState
            class="h-full"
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
                onclick={onOpenExtractionRules}
              >
                <Brain class="size-3.5" />
                Configure extraction rules
              </Button>
            {/snippet}
          </EmptyState>
        {:else if hasSearchQuery}
          <EmptyState
            class="h-full"
            illustration="search"
            title="No memory matches this search"
            description="Clear the search to see every memory."
          >
            {#snippet actions()}
              <Button variant="outline" size="sm" onclick={clearSearch}>Clear search</Button>
            {/snippet}
          </EmptyState>
        {:else if isArchivedTab}
          <EmptyState
            class="h-full"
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
            class="h-full"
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
            <span class="flex min-w-0 items-center gap-1.5">
              <span
                class="shrink-0 rounded-full bg-muted px-2 py-0.5 text-micro text-muted-foreground"
                title={memory.visibility === 'org'
                  ? 'Organization memory visible in every project'
                  : 'Project memory visible only in its own project'}
              >
                {memory.visibility === 'org' ? 'Org' : 'Project'}
              </span>
              <span
                class="block truncate text-label font-medium text-foreground"
                title={memory.content}
              >
                {memory.content}
              </span>
            </span>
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
                <Tooltip.Content side="top" class="z-(--z-popover) text-caption">
                  {columnId === 'updatedAt' ? 'Updated' : 'Created'} · {formatDate(timestamp)}
                </Tooltip.Content>
              </Tooltip.Root>
            </Tooltip.Provider>
          {/if}
        {/snippet}
      </EntityDataTable>
    </ConsoleLayout>
  </div>

  <Dialog.Root
    open={activeMemory !== null}
    onOpenChange={(open) => {
      if (!open) activeMemoryId = null;
    }}
  >
    <Dialog.Content
      showCloseButton={false}
      class="z-(--z-popover) flex h-[min(680px,calc(100dvh-64px))] w-[min(560px,calc(100vw-32px))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
    >
      {#if activeMemory}
        <MemoryDetail
          {organizationId}
          initialMemory={activeMemory}
          onClose={closeDetail}
          onDeleted={handleDetailDeleted}
          onUpdated={handleDetailUpdated}
        />
      {/if}
    </Dialog.Content>
  </Dialog.Root>
</div>

<AlertDialog.Root bind:open={bulkDeleteOpen}>
  <AlertDialog.Content class="z-(--z-popover) rounded-md border-border">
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
          <span class="min-w-0 truncate">{memoryPreview(memory, 80)}</span>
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
  <Dialog.Content class="z-(--z-popover) w-[min(560px,calc(100vw-32px))] max-w-none">
    <Dialog.Header>
      <Dialog.Title>New memory</Dialog.Title>
      <Dialog.Description>
        Add a durable statement every teammate and agent on this project can reuse.
      </Dialog.Description>
    </Dialog.Header>
    <div class="grid gap-3">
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
