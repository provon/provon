<script lang="ts">
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import ListTodo from '@lucide/svelte/icons/list-todo';
  import { AGENT_TASK_STATUS_GROUPS } from '@provon/tasks/tasks';
  import { presetViewTabClass } from '$lib/components/data-views/PresetViewTabs.svelte';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import TaskList from '../../../../components/TaskList.svelte';
  import TaskAlertSettings from '../../../../components/TaskAlertSettings.svelte';
  import {
    agentTaskStatusIcons,
    type TaskStageIconComponent,
  } from '../../../../components/task-stage-icons';
  import { AGENT_TASK_STATUS_LABELS } from '../../../../components/task-view';
  import type { load } from './page';

  type PageData = Awaited<ReturnType<typeof load>>;

  let { data }: { data: PageData } = $props();

  const statusFilters: readonly {
    value: string;
    label: string;
    icon: TaskStageIconComponent;
  }[] = [
    { value: '', label: 'All', icon: ListTodo },
    ...AGENT_TASK_STATUS_GROUPS.map((status) => ({
      value: status,
      label: AGENT_TASK_STATUS_LABELS[status],
      icon: agentTaskStatusIcons[status],
    })),
  ];

  function statusHref(status: string): string {
    const base = workspaceProjectRoutes.tasks(data.projectSlug);
    return status ? `${base}?status=${status}` : base;
  }
</script>

<svelte:head>
  <title>Tasks · Provon</title>
</svelte:head>

{#snippet errorAlert(message: string)}
  <div
    class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive-muted px-3 py-2 text-label text-destructive-muted-foreground"
    role="alert"
  >
    <CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <span class="min-w-0 flex-1">{message}</span>
  </div>
{/snippet}

<section class="flex w-full min-w-0 flex-col gap-6">
  {#if data.runnersError}
    {@render errorAlert(data.runnersError)}
  {/if}

  <section class="flex flex-col gap-3">
    {#if data.taskAlertUserId}
      <TaskAlertSettings projectId={data.projectId} userId={data.taskAlertUserId} />
    {/if}
    <nav class="flex flex-wrap items-center gap-1" aria-label="Filter tasks by status">
      {#each statusFilters as filter (filter.value)}
        {@const TabIcon = filter.icon}
        <a
          href={statusHref(filter.value)}
          class={presetViewTabClass(data.status === filter.value)}
          aria-current={data.status === filter.value ? 'page' : undefined}
        >
          <TabIcon class="size-3.5 shrink-0" aria-hidden="true" />
          <span>{filter.label}</span>
        </a>
      {/each}
    </nav>
    <TaskList
      projectSlug={data.projectSlug}
      tasks={data.tasks}
      runners={data.runners}
      error={data.tasksError}
      emptyDescription="No tasks match this view. Switch the filter or create a new task."
    />
  </section>
</section>
