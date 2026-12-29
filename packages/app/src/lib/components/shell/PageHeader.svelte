<script lang="ts">
  import type { Component, Snippet } from 'svelte';
  import { cn } from '$lib/utils';

  let {
    title,
    description,
    meta,
    icon,
    actions,
    class: className,
  }: {
    title: string;
    description?: string;
    /** Inline metadata rendered on the title baseline (e.g. a count). */
    meta?: Snippet;
    icon?: Component;
    actions?: Snippet;
    class?: string;
  } = $props();

  const Icon = $derived(icon);
</script>

<div
  class={cn(
    'flex flex-col gap-4 md:flex-row md:items-start md:justify-between',
    className,
  )}
  data-window-chrome-leading
>
  <div class="flex min-w-0 items-center gap-4">
    {#if Icon}
      <span
        class="flex size-12 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted text-muted-foreground"
      >
        <Icon class="size-5" />
      </span>
    {/if}
    <div class="min-w-0">
      <div class="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h1 class="text-panel-title font-medium tracking-tight-title text-foreground">{title}</h1>
        {#if meta}
          {@render meta()}
        {/if}
      </div>
      {#if description}
        <p class="mt-2 max-w-2xl text-body leading-body text-muted-foreground">{description}</p>
      {/if}
    </div>
  </div>

  {#if actions}
    <div class="flex shrink-0 items-center gap-2">
      {@render actions()}
    </div>
  {/if}
</div>
