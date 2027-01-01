<script lang="ts">
  import { untrack } from 'svelte';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ListFilter from '@lucide/svelte/icons/list-filter';
  import ListTodo from '@lucide/svelte/icons/list-todo';
  import Search from '@lucide/svelte/icons/search';
  import {
    AGENT_TASK_STATUS_GROUPS,
    type AgentTaskStatusGroup,
    type AgentTaskView,
    type TaskRunnerView,
  } from '@provon/tasks/tasks';
  import { listAgentTasks } from '$lib/api/tasks';
  import { apiClient } from '$lib/api/browser-client';
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import * as Sidebar from '$lib/components/ui/sidebar/index.js';
  import { Spinner } from '$lib/components/ui/spinner';
  import { cn } from '$lib/utils';
  import TaskList from './TaskList.svelte';
  import TaskSearchOverlay from './TaskSearchOverlay.svelte';
  import { agentTaskStatusIcons, type TaskStageIconComponent } from './task-stage-icons';
  import { AGENT_TASK_STATUS_LABELS } from './task-view';

  let {
    projectId,
    projectSlug,
    projectName,
    runners,
    tasks,
    nextCursor = null,
    error = null,
    activeTaskId = null,
  }: {
    projectId: string;
    projectSlug: string;
    projectName: string;
    runners: readonly TaskRunnerView[];
    tasks: readonly AgentTaskView[];
    nextCursor?: string | null;
    error?: string | null;
    activeTaskId?: string | null;
  } = $props();

  const sidebar = Sidebar.useSidebar();
  const PAGE_SIZE = 50;
  const SEARCH_DELAY_MS = 200;

  let items = $state<AgentTaskView[]>([]);
  let cursor = $state<string | null>(null);
  let listError = $state<string | null>(null);
  let loading = $state(false);
  let loadingMore = $state(false);
  let listRequestSeq = 0;

  let status = $state<AgentTaskStatusGroup | ''>('');
  let searchOpen = $state(false);
  let searchResults = $state<AgentTaskView[] | null>(null);
  let searchLoading = $state(false);
  let searchError = $state<string | null>(null);
  let searchRequestSeq = 0;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;

  const statusFilters: readonly {
    value: AgentTaskStatusGroup | '';
    label: string;
    icon: TaskStageIconComponent;
  }[] = [
    { value: '', label: 'All tasks', icon: ListTodo },
    ...AGENT_TASK_STATUS_GROUPS.map((group) => ({
      value: group,
      label: AGENT_TASK_STATUS_LABELS[group],
      icon: agentTaskStatusIcons[group],
    })),
  ];

  const activeFilterLabel = $derived(status ? AGENT_TASK_STATUS_LABELS[status] : 'All tasks');
  const emptyDescription = $derived(
    items.length === 0
      ? 'No tasks yet. Start one with New task.'
      : 'No tasks match this view. Switch the filter or create a new task.',
  );

  $effect(() => {
    const incomingTasks = tasks;
    const incomingCursor = nextCursor ?? null;
    const incomingError = error;
    untrack(() => {
      items = [...incomingTasks];
      cursor = incomingCursor;
      listError = incomingError;
      if (status) void reloadList();
    });
  });

  async function reloadList(): Promise<void> {
    const seq = ++listRequestSeq;
    loading = true;
    listError = null;
    try {
      const result = await listAgentTasks(apiClient.withProject(projectId), {
        limit: PAGE_SIZE,
        ...(status ? { status } : {}),
      });
      if (seq !== listRequestSeq) return;
      items = result.tasks;
      cursor = result.next_cursor;
    } catch (cause) {
      if (seq !== listRequestSeq) return;
      listError = cause instanceof Error ? cause.message : 'Failed to load tasks.';
    } finally {
      if (seq === listRequestSeq) loading = false;
    }
  }

  function selectStatus(next: AgentTaskStatusGroup | ''): void {
    if (next === status) return;
    status = next;
    void reloadList();
  }

  async function loadMore(): Promise<void> {
    if (loadingMore || loading || !cursor) return;
    const seq = listRequestSeq;
    loadingMore = true;
    listError = null;
    try {
      const result = await listAgentTasks(apiClient.withProject(projectId), {
        limit: PAGE_SIZE,
        cursor,
        ...(status ? { status } : {}),
      });
      if (seq !== listRequestSeq) return;
      const seen = new Set(items.map((task) => task.id));
      items = [...items, ...result.tasks.filter((task) => !seen.has(task.id))];
      cursor = result.next_cursor;
    } catch (cause) {
      if (seq !== listRequestSeq) return;
      listError = cause instanceof Error ? cause.message : 'Failed to load more tasks.';
    } finally {
      if (seq === listRequestSeq) loadingMore = false;
    }
  }

  function onSearchQuery(query: string): void {
    const trimmed = query.trim();
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    if (!trimmed) {
      searchResults = null;
      searchError = null;
      searchLoading = false;
      return;
    }
    searchLoading = true;
    searchError = null;
    searchTimer = setTimeout(() => {
      searchTimer = null;
      void runSearch(trimmed);
    }, SEARCH_DELAY_MS);
  }

  async function runSearch(query: string): Promise<void> {
    const seq = ++searchRequestSeq;
    try {
      const result = await listAgentTasks(apiClient.withProject(projectId), {
        limit: PAGE_SIZE,
        query,
        ...(status ? { status } : {}),
      });
      if (seq !== searchRequestSeq) return;
      searchResults = result.tasks;
    } catch (cause) {
      if (seq !== searchRequestSeq) return;
      searchResults = [];
      searchError = cause instanceof Error ? cause.message : 'Search failed.';
    } finally {
      if (seq === searchRequestSeq) searchLoading = false;
    }
  }

  function closeSearch(): void {
    searchOpen = false;
    searchResults = null;
    searchError = null;
    searchLoading = false;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
  }

  function closeMobileSidebar(): void {
    sidebar.setOpenMobile(false);
  }
</script>

<div class="flex min-h-0 flex-1 flex-col border-t border-sidebar-border pt-2">
  <div class="flex shrink-0 items-center gap-1.5 pb-1 pl-6 pr-3">
    <span class="min-w-0 flex-1 truncate text-label text-muted-foreground">
      <span class="font-medium text-foreground tabular-nums">{items.length}</span>
      {items.length === 1 ? 'task' : 'tasks'}
      {#if cursor}
        <span class="text-muted-foreground">+</span>
      {/if}
    </span>
    {#if loading}
      <Spinner class="size-3 shrink-0 text-muted-foreground" />
    {/if}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            aria-label="Filter tasks by status"
            title="Filter tasks by status"
            class={cn(
              'inline-flex h-6 max-w-28 min-w-0 shrink items-center gap-1 rounded-full px-1.5 text-caption font-medium transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none data-[state=open]:bg-foreground/5',
              status ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            <ListFilter class="size-3.5 shrink-0" aria-hidden="true" />
            <span class="min-w-0 truncate">{activeFilterLabel}</span>
            <ChevronDown class="size-3 shrink-0" aria-hidden="true" />
          </button>
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" sideOffset={4} class="w-48">
        {#each statusFilters as filter (filter.value)}
          {@const ItemIcon = filter.icon}
          <DropdownMenu.Item
            class="cursor-pointer rounded-md text-label"
            onclick={() => selectStatus(filter.value)}
          >
            <span class="flex w-full min-w-0 items-center gap-2">
              <ItemIcon class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate">{filter.label}</span>
              {#if status === filter.value}
                <Check class="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
              {/if}
            </span>
          </DropdownMenu.Item>
        {/each}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
    <button
      type="button"
      aria-label="Search tasks"
      title="Search tasks"
      aria-haspopup="dialog"
      class="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
      onclick={() => (searchOpen = true)}
    >
      <Search class="size-3.5" aria-hidden="true" />
    </button>
  </div>

  <div class="min-h-0 flex-1 overflow-y-auto px-3 pb-2">
    <TaskList
      {projectSlug}
      {projectName}
      {runners}
      tasks={items}
      error={listError}
      {activeTaskId}
      {emptyDescription}
      onNavigate={closeMobileSidebar}
    />
    {#if cursor}
      <div class="mt-1.5 flex justify-center px-2">
        <Button
          variant="ghost"
          size="xs"
          class="text-muted-foreground hover:text-foreground"
          disabled={loadingMore}
          onclick={() => void loadMore()}
        >
          {#if loadingMore}<Spinner class="size-3" />{/if}
          {loadingMore ? 'Loading…' : 'Load more'}
        </Button>
      </div>
    {/if}
  </div>

  {#if searchOpen}
    <TaskSearchOverlay
      tasks={items}
      results={searchResults}
      loading={searchLoading}
      error={searchError}
      {projectSlug}
      {activeTaskId}
      onSearch={onSearchQuery}
      onNavigate={closeMobileSidebar}
      onClose={closeSearch}
    />
  {/if}
</div>
