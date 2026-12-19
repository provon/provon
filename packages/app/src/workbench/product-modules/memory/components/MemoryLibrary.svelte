<script lang="ts">
  import { untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { apiClient } from '$lib/api/browser-client';
  import { deleteMemory, listMemories, type MemoryRecord } from '$lib/api/memories';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import * as Select from '$lib/components/ui/select';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import { formatDate } from '$lib/utils/format';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { MEMORY_KINDS } from '@provon/memory';
  import Brain from '@lucide/svelte/icons/brain';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Search from '@lucide/svelte/icons/search';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
  import { toast } from 'svelte-sonner';
  import {
    EMPTY_MEMORY_FILTERS,
    effectiveMemoryStatus,
    filterMemories,
    formatConfidence,
    memoryKindBadgeVariant,
    memoryKindLabel,
    memoryPreview,
    memoryStatusBadgeVariant,
    memoryStatusLabel,
    summarizeMemories,
    type MemoryFilters,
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

  let memories = $state<MemoryRecord[]>(untrack(() => initialMemories));
  let loadError = $state<string | null>(untrack(() => initialError));
  let filters = $state<MemoryFilters>({ ...EMPTY_MEMORY_FILTERS });
  let refreshing = $state(false);
  let pendingDelete = $state<MemoryRecord | null>(null);
  let deleting = $state(false);

  function openExtractionRules(): void {
    void goto(workspaceProjectRoutes.rules(projectId, { family: 'memories' }));
  }

  const summary = $derived(summarizeMemories(memories));
  const visible = $derived(filterMemories(memories, filters));
  const pendingDeleteLabel = $derived(
    pendingDelete ? pendingDelete.title?.trim() || memoryPreview(pendingDelete, 80) : '',
  );

  async function refresh(): Promise<void> {
    refreshing = true;
    try {
      memories = await listMemories(apiClient.withProject(projectId), { limit: 200 });
      loadError = null;
    } catch (cause) {
      loadError = cause instanceof Error ? cause.message : 'Failed to reload memories.';
    } finally {
      refreshing = false;
    }
  }

  function openMemory(memory: MemoryRecord): void {
    void goto(workspaceProjectRoutes.memory(projectId, memory.id));
  }

  async function confirmDelete(): Promise<void> {
    if (!pendingDelete) return;
    deleting = true;
    const target = pendingDelete;
    try {
      await deleteMemory(apiClient.withProject(projectId), target.id);
      memories = memories.filter((entry) => entry.id !== target.id);
      toast.success('Memory forgotten');
      pendingDelete = null;
    } catch (cause) {
      toast.error('Failed to forget memory', {
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      deleting = false;
    }
  }

  const statTiles = $derived([
    { label: 'Total', value: summary.total, tone: 'text-foreground' },
    { label: 'Active', value: summary.active, tone: 'text-success' },
    { label: 'Superseded', value: summary.superseded, tone: 'text-muted-foreground' },
    { label: 'Expired', value: summary.expired, tone: 'text-warning' },
  ]);
</script>

<div class="flex h-full min-h-0 flex-col gap-5 overflow-y-auto bg-background px-6 py-6">
  <header class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex items-start gap-3">
      <div class="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
        <Brain class="size-5" />
      </div>
      <div>
        <h1 class="text-title-lg font-semibold tracking-tight">Memories</h1>
        <p class="mt-1 max-w-2xl text-body text-muted-foreground">
          Durable, project-scoped facts and preferences extracted from settled conversations.
          Memories are data for agents, never instructions, and never feed the synchronous guard.
        </p>
      </div>
    </div>
    <div class="flex items-center gap-2">
      <Button variant="outline" size="sm" onclick={refresh} disabled={refreshing}>
        <RefreshCw class="size-4 {refreshing ? 'animate-spin' : ''}" />
        Refresh
      </Button>
      <Button variant="outline" size="sm" onclick={openExtractionRules}>
        <SlidersHorizontal class="size-4" />
        Extraction rules
      </Button>
    </div>
  </header>

  {#if loadError}
    <div class="rounded-lg border border-destructive/30 bg-destructive-muted px-4 py-3 text-body text-destructive-muted-foreground">
      {loadError}
    </div>
  {/if}

  <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {#each statTiles as tile (tile.label)}
        <div class="rounded-xl border border-border bg-card px-4 py-3 shadow-sm">
          <div class="text-caption text-muted-foreground">{tile.label}</div>
          <div class="mt-1 text-metric font-semibold tabular-nums {tile.tone}">{tile.value}</div>
        </div>
      {/each}
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <div class="relative min-w-56 flex-1">
        <Search class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          class="pl-9"
          placeholder="Search content, title, topics…"
          bind:value={filters.query}
        />
      </div>
      <Select.Root
        type="single"
        value={filters.kind}
        onValueChange={(value: string) => (filters.kind = value as MemoryFilters['kind'])}
      >
        <Select.Trigger class="w-44">
          {filters.kind === 'all' ? 'All kinds' : memoryKindLabel(filters.kind)}
        </Select.Trigger>
        <Select.Content>
          <Select.Item value="all">All kinds</Select.Item>
          {#each MEMORY_KINDS as kind (kind)}
            <Select.Item value={kind}>{memoryKindLabel(kind)}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
      <Select.Root
        type="single"
        value={filters.status}
        onValueChange={(value: string) => (filters.status = value as MemoryFilters['status'])}
      >
        <Select.Trigger class="w-40">
          {filters.status === 'all' ? 'All statuses' : memoryStatusLabel(filters.status)}
        </Select.Trigger>
        <Select.Content>
          <Select.Item value="all">All statuses</Select.Item>
          <Select.Item value="active">Active</Select.Item>
          <Select.Item value="superseded">Superseded</Select.Item>
          <Select.Item value="expired">Expired</Select.Item>
        </Select.Content>
      </Select.Root>
    </div>

    <div class="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
      {#if visible.length === 0}
        <EmptyState
          bordered={false}
          title={memories.length === 0 ? 'No memories yet' : 'No matching memories'}
          description={memories.length === 0
            ? 'Enable a memory extraction rule and settle a conversation to generate the first memory.'
            : 'Try clearing the search or filters.'}
        />
      {:else}
        <div class="overflow-x-auto">
          <table class="w-full min-w-[820px] border-collapse text-left text-body">
            <thead>
              <tr class="border-b border-border bg-muted/40 text-caption text-muted-foreground">
                <th class="px-4 py-2.5 font-medium">Memory</th>
                <th class="w-40 px-4 py-2.5 font-medium">Kind</th>
                <th class="w-24 px-4 py-2.5 font-medium">Confidence</th>
                <th class="w-28 px-4 py-2.5 font-medium">Status</th>
                <th class="w-32 px-4 py-2.5 font-medium">Updated</th>
                <th class="w-14 px-2 py-2.5" aria-label="Actions"></th>
              </tr>
            </thead>
            <tbody>
              {#each visible as memory (memory.id)}
                <tr
                  class="group cursor-pointer border-b border-border/60 align-top transition-colors last:border-0 hover:bg-muted/40"
                  onclick={() => openMemory(memory)}
                  onkeydown={(event) => {
                    if (event.key === 'Enter') openMemory(memory);
                  }}
                  role="link"
                  tabindex="0"
                >
                  <td class="px-4 py-3">
                    <div class="flex items-center gap-2">
                      <span class="font-medium text-foreground">
                        {memory.title?.trim() || memoryPreview(memory, 80)}
                      </span>
                    </div>
                    {#if memory.title?.trim()}
                      <p class="mt-0.5 line-clamp-2 text-caption text-muted-foreground">
                        {memoryPreview(memory)}
                      </p>
                    {/if}
                    {#if memory.topics.length > 0}
                      <div class="mt-1.5 flex flex-wrap gap-1">
                        {#each memory.topics.slice(0, 4) as topic (topic)}
                          <span class="rounded-full bg-muted px-2 py-0.5 text-micro text-muted-foreground">
                            {topic}
                          </span>
                        {/each}
                      </div>
                    {/if}
                  </td>
                  <td class="px-4 py-3">
                    <Badge variant={memoryKindBadgeVariant(memory.kind)}>
                      {memoryKindLabel(memory.kind)}
                    </Badge>
                  </td>
                  <td class="px-4 py-3 tabular-nums text-muted-foreground">
                    {formatConfidence(memory.confidence)}
                  </td>
                  <td class="px-4 py-3">
                    <Badge variant={memoryStatusBadgeVariant(effectiveMemoryStatus(memory))}>
                      {memoryStatusLabel(effectiveMemoryStatus(memory))}
                    </Badge>
                  </td>
                  <td class="px-4 py-3 text-caption text-muted-foreground">
                    {formatDate(memory.updatedAt)}
                  </td>
                  <td class="px-2 py-3 text-right">
                    <Button
                      variant="ghost"
                      size="icon"
                      class="size-8 text-muted-foreground hover:text-destructive"
                      aria-label={`Forget ${memory.title || 'memory'}`}
                      onclick={(event) => {
                        event.stopPropagation();
                        pendingDelete = memory;
                      }}
                    >
                      <Trash2 class="size-4" />
                    </Button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <div class="border-t border-border px-4 py-2 text-caption text-muted-foreground">
          Showing {visible.length} of {memories.length} memories
        </div>
      {/if}
    </div>
</div>

<AlertDialog.Root open={pendingDelete !== null} onOpenChange={(open) => !open && (pendingDelete = null)}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Forget this memory?</AlertDialog.Title>
      <AlertDialog.Description>
        This permanently deletes “{pendingDeleteLabel}”. Future extraction will not restore it
        unless the same fact is observed again.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel disabled={deleting}>Cancel</AlertDialog.Cancel>
      <AlertDialog.Action
        class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
        disabled={deleting}
        onclick={confirmDelete}
      >
        {deleting ? 'Deleting…' : 'Forget memory'}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
