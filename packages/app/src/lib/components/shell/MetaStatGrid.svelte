<script lang="ts">
  import { cn } from '$lib/utils';

  export interface MetaStat {
    label: string;
    value: string | number;
  }

  let {
    stats,
    columns = 4,
    class: className,
  }: {
    stats: MetaStat[];
    columns?: 2 | 3 | 4;
    class?: string;
  } = $props();

  const columnsClass = $derived(
    columns === 2
      ? 'grid-cols-2'
      : columns === 3
        ? 'grid-cols-2 md:grid-cols-3'
        : 'grid-cols-2 md:grid-cols-4',
  );
</script>

<div
  class={cn(
    'grid flex-none gap-5 border-b border-border bg-card p-5',
    columnsClass,
    className,
  )}
>
  {#each stats as stat (stat.label)}
    <div class="flex flex-col gap-1">
      <span class="text-caption font-medium text-muted-foreground">
        {stat.label}
      </span>
      <span class="text-title font-medium text-foreground">{stat.value}</span>
    </div>
  {/each}
</div>
