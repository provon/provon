<script lang="ts">
  import TaskDetail from '../../../../../components/TaskDetail.svelte';
  import type { load } from './page';

  type PageData = Awaited<ReturnType<typeof load>>;

  let { data }: { data: PageData } = $props();
</script>

<svelte:head>
  <title>Task · Provon</title>
</svelte:head>

<TaskDetail
  projectId={data.projectId}
  projectSlug={data.projectSlug}
  initialTask={data.initialTask}
  initialMessages={data.initialMessages}
  initialRuns={data.initialRuns}
  initialComments={data.initialComments}
  initialQuestions={data.initialQuestions}
  initialWatches={data.initialWatches}
  initialWatchEvents={data.initialWatchEvents}
  runners={data.runners}
/>
