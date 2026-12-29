<script lang="ts">
  import { page } from '$app/state';
  import PageStack from '$lib/components/shell/PageStack.svelte';
  import WorkbenchShell from '../../../WorkbenchShell.svelte';

  let { data, children } = $props();

  // Dense console views declare `scrollMode: 'contained'` from their own
  // load functions; ordinary content-sized pages omit it and default to 'page'.
  // Split workspaces also declare `fullBleed` to render edge-to-edge inside the
  // content area instead of the page gutter.
  const scrollMode = $derived(page.data.scrollMode ?? 'page');
  const fullBleed = $derived(page.data.fullBleed === true);
</script>

<WorkbenchShell {data}>
  <PageStack overflow={scrollMode} bleed={fullBleed}>
    {@render children?.()}
  </PageStack>
</WorkbenchShell>
