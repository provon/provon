<script lang="ts">
  import { goto } from '$app/navigation';
  import Search from '@lucide/svelte/icons/search';
  import X from '@lucide/svelte/icons/x';
  import type { AgentTaskView } from '@provon/tasks/tasks';
  import * as Dialog from '$lib/components/ui/dialog';
  import { Spinner } from '$lib/components/ui/spinner';
  import { cn } from '$lib/utils';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import TaskAgentIcon from './TaskAgentIcon.svelte';
  import {
    agentTaskDisplayStatus,
    formatTaskListAge,
    formatTaskListTime,
    isAgentTaskCanceling,
    promptExcerpt,
  } from './task-view';

  let {
    tasks,
    results = null,
    loading = false,
    error = null,
    projectSlug,
    activeTaskId = null,
    onSearch,
    onNavigate,
    onClose,
  }: {
    /** Tasks already loaded in the sidebar; shown while the query is empty. */
    tasks: readonly AgentTaskView[];
    /** Server search matches for the current query; null until a search runs. */
    results?: readonly AgentTaskView[] | null;
    loading?: boolean;
    error?: string | null;
    projectSlug: string;
    activeTaskId?: string | null;
    onSearch: (query: string) => void;
    onNavigate?: () => void;
    onClose: () => void;
  } = $props();

  let searchQuery = $state('');
  let activeIndex = $state(0);
  let searchInputEl = $state<HTMLInputElement | null>(null);

  const trimmedQuery = $derived(searchQuery.trim());
  const searching = $derived(trimmedQuery.length > 0);
  const visibleTasks = $derived.by(() => {
    if (!searching) return tasks;
    return results ?? [];
  });
  const activeIndexClamped = $derived(
    visibleTasks.length === 0 ? 0 : Math.min(activeIndex, visibleTasks.length - 1),
  );

  $effect(() => {
    searchInputEl?.focus();
  });

  function taskHref(task: AgentTaskView): string {
    return workspaceProjectRoutes.task(projectSlug, task.id);
  }

  function handleInput(event: Event & { currentTarget: HTMLInputElement }): void {
    searchQuery = event.currentTarget.value;
    activeIndex = 0;
    onSearch(searchQuery);
  }

  function clearSearch(): void {
    searchQuery = '';
    activeIndex = 0;
    onSearch('');
    searchInputEl?.focus();
  }

  function selectTask(task: AgentTaskView): void {
    onClose();
    onNavigate?.();
    void goto(taskHref(task));
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (visibleTasks.length > 0) {
        activeIndex = (activeIndexClamped + 1) % visibleTasks.length;
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (visibleTasks.length > 0) {
        activeIndex = (activeIndexClamped - 1 + visibleTasks.length) % visibleTasks.length;
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const task = visibleTasks[activeIndexClamped];
      if (task) selectTask(task);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  }

  function taskStatusLabel(task: AgentTaskView): string {
    return agentTaskDisplayStatus(task).label;
  }
</script>

<Dialog.Root
  open={true}
  onOpenChange={(next) => {
    if (!next) onClose();
  }}
>
  <Dialog.Content
    showCloseButton={false}
    overlayClass="bg-foreground/20 supports-backdrop-filter:backdrop-blur-sm"
    class="z-(--z-modal) top-[12vh] left-1/2 flex max-h-[min(70vh,560px)] w-[min(680px,calc(100vw-32px))] max-w-none -translate-x-1/2 translate-y-0 flex-col gap-0 overflow-hidden rounded-2xl border border-border bg-card p-0 text-foreground outline-none sm:max-w-none"
  >
    <Dialog.Title class="sr-only">Search tasks</Dialog.Title>
    <Dialog.Description class="sr-only">
      Search this project's tasks by prompt, comment, or answer and open one.
    </Dialog.Description>

    <header class="flex shrink-0 items-center gap-2 px-4 pt-4 pb-3">
      <div class="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-border bg-background px-3">
        <Search class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          bind:this={searchInputEl}
          value={searchQuery}
          oninput={handleInput}
          onkeydown={handleKeydown}
          type="text"
          placeholder="Search tasks, comments, and answers…"
          aria-label="Search tasks"
          autocomplete="off"
          class="min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-foreground outline-none placeholder:text-muted-foreground focus:outline-none"
        />
        {#if searching}
          <button
            type="button"
            aria-label="Clear search"
            title="Clear search"
            class="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            onclick={clearSearch}
          >
            <X class="size-3.5" aria-hidden="true" />
          </button>
        {/if}
      </div>
      <button
        type="button"
        aria-label="Close search"
        title="Close search"
        class="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        onclick={onClose}
      >
        <X class="size-4" aria-hidden="true" />
      </button>
    </header>

    <div class="flex shrink-0 items-center justify-between gap-2 px-5 pb-1.5">
      <span class="text-caption font-medium text-muted-foreground">
        {searching ? 'Matching tasks' : 'Recent tasks'}
      </span>
      <span class="flex items-center gap-1.5 text-caption tabular-nums text-muted-foreground">
        {#if loading && searching}
          <Spinner class="size-3" />
        {/if}
        {visibleTasks.length}
      </span>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
      {#if error}
        <div class="mx-2 my-4 rounded-lg border border-destructive/30 bg-destructive-muted px-3 py-2 text-caption text-destructive-muted-foreground" role="alert">
          {error}
        </div>
      {:else if visibleTasks.length === 0}
        <div class="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
          {#if searching && loading && results === null}
            <p class="m-0 flex items-center gap-2 text-label text-muted-foreground">
              <Spinner class="size-3.5" /> Searching…
            </p>
          {:else}
            <p class="m-0 text-label font-medium text-foreground">
              {searching ? 'No matching tasks' : 'No tasks yet'}
            </p>
            <p class="m-0 text-caption leading-copy text-muted-foreground">
              {searching
                ? `No tasks match “${trimmedQuery}”.`
                : 'Tasks for this project will appear here.'}
            </p>
          {/if}
        </div>
      {:else}
        <ul class="m-0 flex list-none flex-col gap-0.5 p-0" aria-label="Tasks">
          {#each visibleTasks as task, index (task.id)}
            {@const selected = task.id === activeTaskId}
            <li>
              <a
                href={taskHref(task)}
                aria-current={selected ? 'page' : undefined}
                title={taskStatusLabel(task)}
                onmouseenter={() => (activeIndex = index)}
                onclick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  selectTask(task);
                }}
                class={cn(
                  'flex h-10 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-label text-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none',
                  activeIndexClamped === index
                    ? 'bg-foreground/[0.06]'
                    : 'hover:bg-foreground/[0.04]',
                  selected && 'font-medium',
                )}
              >
                <TaskAgentIcon
                  agent={task.latest_run?.agent ?? ''}
                  stage={task.stage}
                  canceling={isAgentTaskCanceling(task)}
                />
                <span class="min-w-0 flex-1 truncate">
                  {promptExcerpt(task.prompt, 160) || 'Task'}
                </span>
                <span class="shrink-0 text-caption text-muted-foreground">
                  {taskStatusLabel(task)}
                </span>
                <span
                  class="w-8 shrink-0 text-right text-caption tabular-nums text-muted-foreground"
                  title={formatTaskListTime(task.updated_at)}
                >
                  {formatTaskListAge(task.updated_at)}
                </span>
              </a>
            </li>
          {/each}
        </ul>
      {/if}
    </div>

    <footer class="flex shrink-0 items-center justify-between border-t border-border-subtle px-4 py-2 text-caption text-muted-foreground">
      <span>Esc to close</span>
      <span class="flex items-center gap-3">
        <span>↑↓ Navigate</span>
        <span>↵ Open</span>
      </span>
    </footer>
  </Dialog.Content>
</Dialog.Root>
