<script lang="ts">
  import type { AgentTaskView } from '@provon/tasks/tasks';
  import { cn } from '$lib/utils';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { taskAttentionFor } from '@provon/tasks/task-attention';
  import TaskAgentIcon from './TaskAgentIcon.svelte';
  import {
    agentTaskStatusLabel,
    formatTaskListAge,
    formatTaskListTime,
    isAgentTaskCanceling,
    promptExcerpt,
  } from './task-view';

  let {
    projectSlug,
    tasks,
    error = null,
    activeTaskId = null,
    emptyDescription = 'No tasks match this view. Switch the filter or create a new task.',
    onNavigate,
  }: {
    projectSlug: string;
    tasks: readonly AgentTaskView[];
    error?: string | null;
    activeTaskId?: string | null;
    emptyDescription?: string;
    onNavigate?: () => void;
  } = $props();

  function taskHref(task: AgentTaskView): string {
    return workspaceProjectRoutes.task(projectSlug, task.id);
  }

  function statusFor(task: AgentTaskView): string {
    if (isAgentTaskCanceling(task)) return 'Cancellation requested';
    const attention = taskAttentionFor(task, null);
    const note =
      task.stage === 'waiting'
        ? task.wait_note
        : attention && task.stage !== 'review'
          ? attention.headline
          : null;
    const label = agentTaskStatusLabel(task.stage);
    return note ? `${label}: ${note}` : label;
  }
</script>

{#if error}
  <div class="rounded-lg border border-destructive/30 bg-destructive-muted px-2.5 py-2 text-caption text-destructive-muted-foreground" role="alert">
    {error}
  </div>
{:else if tasks.length === 0}
  <p class="m-0 px-2.5 py-6 text-center text-caption leading-5 text-muted-foreground">
    {emptyDescription}
  </p>
{:else}
  <ul class="m-0 flex list-none flex-col gap-0.5 p-0" aria-label="Tasks">
    {#each tasks as task (task.id)}
      {@const selected = task.id === activeTaskId}
      <li>
        <a
          href={taskHref(task)}
          title={statusFor(task)}
          aria-current={selected ? 'page' : undefined}
          onclick={() => onNavigate?.()}
          class={cn(
            'group flex h-10 w-full min-w-0 items-center gap-2.5 rounded-lg pl-2 pr-3 text-label text-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none',
            selected
              ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
              : 'hover:bg-sidebar-accent',
          )}
        >
          <TaskAgentIcon
            agent={task.latest_run?.agent ?? ''}
            stage={task.stage}
            canceling={isAgentTaskCanceling(task)}
          />
          <span class="min-w-0 flex-1 truncate">{promptExcerpt(task.prompt, 96) || 'Task'}</span>
          <span
            class="shrink-0 text-caption tabular-nums text-muted-foreground"
            title={formatTaskListTime(task.updated_at)}
          >
            {formatTaskListAge(task.updated_at)}
          </span>
        </a>
      </li>
    {/each}
  </ul>
{/if}
