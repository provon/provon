<script lang="ts">
  import PageStack from '$lib/components/shell/PageStack.svelte';
  import WorkbenchShell from '../../../workbench-shell/WorkbenchShell.svelte';

  let { data, children } = $props();
</script>

<WorkbenchShell {data}>
  <PageStack>
    {@render children?.()}
  </PageStack>
</WorkbenchShell>
