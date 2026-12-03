<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    id,
    title,
    meta,
    actions,
    children,
  }: {
    id?: string;
    title: string;
    meta?: string | number;
    actions?: Snippet;
    children?: Snippet;
  } = $props();
</script>

<section {id} class="scroll-mt-6">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex min-w-0 items-baseline gap-2">
      <h2 class="text-title font-medium">{title}</h2>
      {#if meta !== undefined && meta !== null}
        <span class="text-caption tabular-nums text-muted-foreground">{meta}</span>
      {/if}
    </div>
    {#if actions}
      <div class="flex shrink-0 items-center gap-1">
        {@render actions()}
      </div>
    {/if}
  </div>
  <div class="mt-2">
    {@render children?.()}
  </div>
</section>
