<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import { checkTaskBlocker } from '@provon/checks/task-blocker';
  import type { TaskRunnerView, AgentTaskView } from '@provon/tasks/tasks';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import { formatDate } from '$lib/utils/format';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import AgentIcon from './AgentIcon.svelte';
  import TaskStageIcon from './TaskStageIcon.svelte';
  import {
    agentTaskModelLabel,
    agentTaskStatusLabel,
    formatTaskListTime,
    isAgentTaskCanceling,
    promptExcerpt,
  } from './task-view';

  let {
    projectSlug,
    tasks,
    runners = [],
    error = null,
    emptyDescription = 'Create a new task and pick a local task runner; its runs, questions, and review appear here.',
  }: {
    projectSlug: string;
    tasks: readonly AgentTaskView[];
    runners?: readonly TaskRunnerView[];
    error?: string | null;
    emptyDescription?: string;
  } = $props();

  function runnerFor(task: AgentTaskView): TaskRunnerView | null {
    const run = task.latest_run;
    return run ? (runners.find((candidate) => candidate.id === run.runner_id) ?? null) : null;
  }

  function agentFor(task: AgentTaskView): string {
    return task.latest_run?.agent ?? '';
  }

  function metaFor(task: AgentTaskView, runner: TaskRunnerView | null): string {
    if (!task.latest_run) return 'No runs yet';
    const parts: string[] = [];
    if (runner) parts.push(runner.device_name);
    const modelLabel = agentTaskModelLabel(task.latest_run, runner);
    if (modelLabel) {
      const effort = task.latest_run.reasoning_effort;
      parts.push(effort ? `${modelLabel} (${effort})` : modelLabel);
    }
    return parts.join(' · ');
  }

  function noteFor(task: AgentTaskView): string | null {
    if (task.stage === 'waiting') return task.wait_note;
    return checkTaskBlocker(task, runnerFor(task))?.title ?? null;
  }

  function titleFor(task: AgentTaskView, note: string | null): string {
    const status = isAgentTaskCanceling(task)
      ? 'Cancellation requested'
      : agentTaskStatusLabel(task.stage);
    return note ? `${status}: ${note}` : status;
  }
</script>

{#if error}
  <div
    class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive-muted px-3 py-2 text-label text-destructive-muted-foreground"
    role="alert"
  >
    <CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <span class="min-w-0 flex-1">{error}</span>
  </div>
{:else if tasks.length === 0}
  <EmptyState
    title="No tasks dispatched yet"
    description={emptyDescription}
    size="compact"
  />
{:else}
  <ul class="overflow-hidden rounded-xl border border-border bg-card" aria-label="Recent tasks">
    {#each tasks as task (task.id)}
      {@const runner = runnerFor(task)}
      {@const agentId = agentFor(task)}
      {@const meta = metaFor(task, runner)}
      {@const note = noteFor(task)}
      {@const canceling = isAgentTaskCanceling(task)}
      <li class="border-b border-border-subtle last:border-b-0">
        <a
          href={workspaceProjectRoutes.task(projectSlug, task.id)}
          title={titleFor(task, note)}
          class="group flex h-12 items-center gap-3 px-4 transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none focus-visible:ring-inset"
        >
          <span
            class="relative flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted dark:border-transparent dark:bg-white"
          >
            {#if agentId}
              <AgentIcon agent={agentId} class="size-4" />
            {:else}
              <CircleAlert class="size-4 text-muted-foreground" aria-hidden="true" />
            {/if}
            <TaskStageIcon stage={task.stage} {canceling} />
          </span>
          <div class="min-w-0 flex-1">
            <div class="truncate text-body font-medium text-foreground">{promptExcerpt(task.prompt)}</div>
            {#if note}<div class="truncate text-caption text-muted-foreground">{note}</div>{/if}
          </div>
          {#if meta}
            <span
              class="hidden max-w-72 shrink-0 truncate text-caption text-muted-foreground md:block"
            >
              {meta}
            </span>
          {/if}
          <span
            class="w-20 shrink-0 whitespace-nowrap text-right text-caption tabular-nums text-muted-foreground"
            title={formatDate(task.updated_at)}
          >
            {formatTaskListTime(task.updated_at)}
          </span>
          <ChevronRight
            class="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            aria-hidden="true"
          />
        </a>
      </li>
    {/each}
  </ul>
{/if}
