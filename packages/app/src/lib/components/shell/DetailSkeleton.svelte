<script lang="ts">
  import { Skeleton } from '$lib/components/ui/skeleton';

  let {
    stats = 4,
  }: {
    /** Number of KPI stat placeholders to render. */
    stats?: 2 | 3 | 4;
  } = $props();

  const columnsClass = $derived(
    stats === 2 ? 'grid-cols-2' : stats === 3 ? 'grid-cols-3' : 'grid-cols-4',
  );
</script>

<div class="flex h-full flex-col space-y-6 bg-card p-6 lg:p-8">
  <div class="flex items-center justify-between border-b border-border pb-4">
    <div class="flex items-center gap-3">
      <Skeleton class="h-6 w-24 rounded-full" />
      <Skeleton class="h-6 w-32" />
    </div>
    <Skeleton class="size-8 rounded" />
  </div>
  <div class="grid {columnsClass} gap-4 border-b border-border pb-4">
    {#each Array(stats) as _, i (i)}
      <div class="space-y-2">
        <Skeleton class="h-3 w-16" />
        <Skeleton class="h-5 w-24" />
      </div>
    {/each}
  </div>
  <div class="flex-1 space-y-4">
    <Skeleton class="h-8 w-48" />
    <Skeleton class="h-64 w-full rounded-lg" />
  </div>
</div>
