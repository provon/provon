<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '$lib/utils';

  let {
    placement = 'start',
    class: className,
    children,
  }: {
    placement?: 'start' | 'end';
    class?: string;
    children?: Snippet;
  } = $props();
</script>

<div class={cn('flex flex-wrap items-center gap-2', placement === 'end' && 'ml-auto', className)}>
  {@render children?.()}
</div>
