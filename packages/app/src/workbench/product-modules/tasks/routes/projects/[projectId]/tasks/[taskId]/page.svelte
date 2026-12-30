<script lang="ts">
  import TaskDetail from '../../../../../components/TaskDetail.svelte';
  import type { load } from './page';

  type PageData = Awaited<ReturnType<typeof load>>;

  let { data }: { data: PageData } = $props();
</script>

<svelte:head>
  <title>Task · Provon</title>
</svelte:head>

{#key data.initialTask.id}
  <TaskDetail
    projectId={data.projectId}
    initialTask={data.initialTask}
    initialMessages={data.initialMessages}
    initialRuns={data.initialRuns}
    initialComments={data.initialComments}
    initialQuestions={data.initialQuestions}
    runners={data.runners}
    members={data.members}
    initialInboxEntry={data.initialInboxEntry}
  />
{/key}
