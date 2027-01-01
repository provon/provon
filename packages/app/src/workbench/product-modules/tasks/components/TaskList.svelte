<script lang="ts">
  import { onMount } from 'svelte';
  import type { AgentTaskView, TaskRunnerView } from '@provon/tasks/tasks';
  import { Tooltip } from 'bits-ui';
  import { cn } from '$lib/utils';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import AgentIcon from './AgentIcon.svelte';
  import TaskHoverPreview from './TaskHoverPreview.svelte';
  import TaskProgressRing from './TaskProgressRing.svelte';
  import {
    agentTaskDisplayStatus,
    agentTaskDisplayToneClass,
    formatTaskListAge,
    promptExcerpt,
  } from './task-view';

  let {
    projectSlug,
    projectName,
    runners,
    tasks,
    error = null,
    activeTaskId = null,
    emptyDescription = 'No tasks match this view. Switch the filter or create a new task.',
    onNavigate,
  }: {
    projectSlug: string;
    projectName: string;
    runners: readonly TaskRunnerView[];
    tasks: readonly AgentTaskView[];
    error?: string | null;
    activeTaskId?: string | null;
    emptyDescription?: string;
    onNavigate?: () => void;
  } = $props();

  const preview = Tooltip.createTether<AgentTaskView>();
  const previewId = $props.id();
  let now = $state(Date.now());
  onMount(() => {
    const timer = window.setInterval(() => (now = Date.now()), 60_000);
    return () => window.clearInterval(timer);
  });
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
  <ul class="m-0 flex list-none flex-col p-0" aria-label="Tasks">
    {#each tasks as task (task.id)}
      {@const selected = task.id === activeTaskId}
      {@const status = agentTaskDisplayStatus(task)}
      {@const name = promptExcerpt(task.prompt, 160) || 'Task'}
      <li>
        <Tooltip.Trigger tether={preview} payload={task} onclick={() => onNavigate?.()}>
          {#snippet child({ props })}
            <a
              {...props}
              type={undefined}
              href={workspaceProjectRoutes.task(projectSlug, task.id)}
              aria-current={selected ? 'page' : undefined}
              class={cn(
                'flex w-full min-w-0 items-start gap-2 rounded-lg px-2.5 py-1.5 text-label transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60 focus-visible:outline-none',
                selected
                  ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                  : 'text-sidebar-foreground/80 hover:bg-sidebar-accent',
              )}
            >
              <span class="flex h-[1lh] w-4 shrink-0 items-center justify-center">
                <AgentIcon agent={task.latest_run?.agent ?? ''} class="size-4 rounded-sm dark:bg-white" />
              </span>
              <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="truncate">{name}</span>
                <span class="flex items-center gap-1.5 text-caption text-muted-foreground">
                  <span class={agentTaskDisplayToneClass(status.tone)} aria-hidden="true">
                    {#if status.tone === 'info'}
                      <TaskProgressRing class="size-2.5" />
                    {:else}
                      <span class="block size-1.5 rounded-full bg-current"></span>
                    {/if}
                  </span>
                  <span class="min-w-0 truncate">{status.label}</span>
                  <time class="ml-auto shrink-0 tabular-nums" datetime={new Date(task.updated_at).toISOString()}>
                    <span class="sr-only">Updated: </span>{formatTaskListAge(task.updated_at, now)}
                  </time>
                </span>
              </span>
            </a>
          {/snippet}
        </Tooltip.Trigger>
      </li>
    {/each}
  </ul>
  <Tooltip.Root tether={preview} delayDuration={0} ignoreNonKeyboardFocus>
    {#snippet children({ payload: task })}
      <Tooltip.Portal>
        <Tooltip.Content
          role="tooltip"
          side="right"
          align="start"
          collisionPadding={8}
          hideWhenDetached
          class="z-(--z-shell-overlay) w-fit data-[side=right]:pl-2 data-[side=left]:pr-2"
        >
          {#snippet child({ props, wrapperProps })}
            <div {...wrapperProps}>
              <div {...props} id={previewId}>
                {#if task}
                  <div
                    data-slot="hover-card-content"
                    class="w-[min(22rem,calc(100vw-2rem))] rounded-2xl bg-popover text-label text-popover-foreground shadow-overlay"
                  >
                    <TaskHoverPreview
                      {task}
                      {projectName}
                      runner={runners.find((runner) => runner.id === task.latest_run?.runner_id)}
                    />
                  </div>
                {/if}
              </div>
            </div>
          {/snippet}
        </Tooltip.Content>
      </Tooltip.Portal>
    {/snippet}
  </Tooltip.Root>
{/if}
