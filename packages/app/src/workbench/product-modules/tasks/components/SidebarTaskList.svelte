<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ListFilter from '@lucide/svelte/icons/list-filter';
  import ListTodo from '@lucide/svelte/icons/list-todo';
  import Search from '@lucide/svelte/icons/search';
  import {
    AGENT_TASK_STATUS_GROUPS,
    type AgentTaskStatusGroup,
    type AgentTaskView,
  } from '@provon/tasks/tasks';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import * as Sidebar from '$lib/components/ui/sidebar/index.js';
  import { cn } from '$lib/utils';
  import TaskList from './TaskList.svelte';
  import TaskSearchOverlay from './TaskSearchOverlay.svelte';
  import {
    agentTaskStatusIcons,
    type TaskStageIconComponent,
  } from './task-stage-icons';
  import {
    AGENT_TASK_STATUS_LABELS,
    filterAgentTasksByStatusGroup,
  } from './task-view';

  let {
    projectSlug,
    tasks,
    error = null,
    activeTaskId = null,
  }: {
    projectSlug: string;
    tasks: readonly AgentTaskView[];
    error?: string | null;
    activeTaskId?: string | null;
  } = $props();

  const sidebar = Sidebar.useSidebar();

  let searchOpen = $state(false);
  let status = $state<AgentTaskStatusGroup | ''>('');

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

  const visibleTasks = $derived(filterAgentTasksByStatusGroup(tasks, status));
  const activeFilterLabel = $derived(status ? AGENT_TASK_STATUS_LABELS[status] : 'All tasks');
  const emptyDescription = $derived(
    tasks.length === 0
      ? 'No tasks yet. Start one with New task.'
      : 'No tasks match this view. Switch the filter or create a new task.',
  );

  function closeMobileSidebar(): void {
    sidebar.setOpenMobile(false);
  }
</script>

<div class="flex min-h-0 flex-1 flex-col border-t border-sidebar-border pt-2">
  <div class="flex shrink-0 items-center gap-1.5 pb-1 pl-6 pr-3">
    <span class="min-w-0 flex-1 truncate text-label text-muted-foreground">
      <span class="font-medium text-foreground tabular-nums">{visibleTasks.length}</span>
      {visibleTasks.length === 1 ? 'task' : 'tasks'}
    </span>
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
            onclick={() => (status = filter.value)}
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
      tasks={visibleTasks}
      {error}
      {activeTaskId}
      {emptyDescription}
      onNavigate={closeMobileSidebar}
    />
  </div>

  {#if searchOpen}
    <TaskSearchOverlay
      tasks={visibleTasks}
      {projectSlug}
      {activeTaskId}
      onNavigate={closeMobileSidebar}
      onClose={() => (searchOpen = false)}
    />
  {/if}
</div>
