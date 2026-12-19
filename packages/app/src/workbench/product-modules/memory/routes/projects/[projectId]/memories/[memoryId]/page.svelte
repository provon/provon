<script lang="ts">
  import MemoryDetail from '../../../../../components/MemoryDetail.svelte';
  import type { load } from './page';

  type PageData = Awaited<ReturnType<typeof load>>;

  let { data }: { data: PageData } = $props();
</script>

<MemoryDetail projectId={data.projectId} initialMemory={data.memory} />
