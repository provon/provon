<script lang="ts">
  import Folder from '@lucide/svelte/icons/folder';
  import Laptop from '@lucide/svelte/icons/laptop';
  import PanelsTopLeft from '@lucide/svelte/icons/panels-top-left';
  import {
    primaryTaskSourceFolder,
    type AgentTaskView,
    type TaskRunnerView,
  } from '@provon/tasks/tasks';
  import { desktopAgentDefinition } from '$lib/desktop-agents/catalog';
  import AgentIcon from './AgentIcon.svelte';
  import TaskStatusBadge from './TaskStatusBadge.svelte';
  import { agentTaskModelLabel, formatTaskTimestamp } from './task-view';

  let { task, projectName, runner }: {
    task: AgentTaskView;
    projectName: string;
    runner?: TaskRunnerView;
  } = $props();

  const run = $derived(task.latest_run);
  const folder = $derived(primaryTaskSourceFolder(task.source_folders));
  const model = $derived(agentTaskModelLabel(run, runner));
  const note = $derived(
    task.open_question?.text || (task.attention?.kind === 'review' ? null : task.attention?.headline),
  );
  // Captured code spans alternate with their surrounding plain text.
  const noteParts = $derived(note?.split(/(?<!`)`([^`\n]+)`(?!`)/g) ?? []);
</script>

<div class="flex flex-col gap-3 px-4 pt-3.5 pb-3">
  <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-muted-foreground">
    <span class="inline-flex min-w-0 flex-1 items-center gap-1.5 text-caption font-medium">
      <PanelsTopLeft class="size-3.5 shrink-0" aria-hidden="true" />
      <span class="sr-only">Project: </span><span class="truncate">{projectName}</span>
    </span>
    <time class="shrink-0 text-micro tabular-nums" datetime={new Date(task.updated_at).toISOString()}>
      Updated {formatTaskTimestamp(task.updated_at)}
    </time>
  </div>
  <p class="m-0 line-clamp-4 text-body leading-5 font-semibold [overflow-wrap:anywhere]">
    {task.prompt.trim() || 'Task'}
  </p>
  {#if note}
    <div class="flex flex-col items-start gap-1 rounded-lg bg-accent/65 px-2.5 py-2">
      <TaskStatusBadge {task} />
      <p class="m-0 line-clamp-4 pl-5 text-label leading-copy text-popover-foreground/85 [overflow-wrap:anywhere]">
        {#each noteParts as part, index}
          {#if index % 2 === 1}
            <code class="rounded bg-foreground/5 px-1">{part}</code>
          {:else}
            {part}
          {/if}
        {/each}
      </p>
    </div>
  {:else}
    <TaskStatusBadge {task} />
  {/if}
</div>
{#if folder || runner?.device_name || run?.agent}
  <dl class="mx-4 my-0 grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-2 gap-y-1.5 border-t border-border pt-2.5 pb-3 text-caption leading-4">
    {#if folder}
      <dt><Folder class="size-3.5" aria-hidden="true" />Folder</dt>
      <dd class="font-mono">{folder.path}</dd>
    {/if}
    {#if runner?.device_name}
      <dt><Laptop class="size-3.5" aria-hidden="true" />Computer</dt>
      <dd>{runner.device_name}</dd>
    {/if}
    {#if run?.agent}
      <dt><AgentIcon agent={run.agent} class="size-3.5 rounded-sm dark:bg-white" />Agent</dt>
      <dd>
        {desktopAgentDefinition(run.agent).label}
        {#if model}<span class="text-muted-foreground">· {model}</span>{/if}
      </dd>
    {/if}
  </dl>
{/if}

<style>
  code {
    font-size: var(--text-caption);
    line-height: inherit;
  }

  dt {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    color: var(--muted-foreground);
  }

  dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }
</style>
