<script lang="ts">
  import MemoryLibrary from '../../../../components/MemoryLibrary.svelte';
  import type { load } from './page';

  type PageData = Awaited<ReturnType<typeof load>>;

  let { data }: { data: PageData } = $props();
</script>

<svelte:head>
  <title>Memories · Provon</title>
</svelte:head>

<MemoryLibrary
  projectId={data.projectId}
  initialMemories={data.memories}
  initialError={data.memoriesError}
/>
