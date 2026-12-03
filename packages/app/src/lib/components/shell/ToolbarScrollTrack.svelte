<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '$lib/utils';

  let {
    children,
    class: className,
  }: {
    children: Snippet;
    class?: string;
  } = $props();
</script>

<!--
  Horizontal scroll track for the flexible cluster inside PageToolbar's
  `leading` snippet. Controls that must stay visible (time range, the new-item
  control) live OUTSIDE the track; overflow-prone clusters (preset view tabs,
  segmented button groups) live inside and scroll instead of wrapping the
  toolbar onto a second row. The scrollbar is hidden on purpose — touch
  swipes, trackpad wheels and keyboard focus still reach every item.
-->
<div
  class={cn(
    'min-w-0 flex-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
    className,
  )}
>
  {@render children()}
</div>
