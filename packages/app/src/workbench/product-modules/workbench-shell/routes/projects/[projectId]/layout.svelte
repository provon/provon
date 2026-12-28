<script lang="ts">
  import { page } from '$app/state';
  import PageStack from '$lib/components/shell/PageStack.svelte';
  import WorkbenchShell from '../../../WorkbenchShell.svelte';
  import TaskBlockerAlerts from '../../../../tasks/components/TaskBlockerAlerts.svelte';

  let { data, children } = $props();

  // Dense console views declare `scrollMode: 'contained'` from their own
  // load functions; ordinary content-sized pages omit it and default to 'page'.
  const scrollMode = $derived(page.data.scrollMode ?? 'page');
</script>

<WorkbenchShell {data}>
  {#if data.taskAlertUserId}
    <TaskBlockerAlerts projectId={data.projectId} projectSlug={data.projectSlug} userId={data.taskAlertUserId} />
  {/if}
  <PageStack overflow={scrollMode}>
    {@render children?.()}
  </PageStack>
</WorkbenchShell>
