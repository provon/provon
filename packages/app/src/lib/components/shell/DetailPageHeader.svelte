<script lang="ts">
  import type { Component, Snippet } from 'svelte';
  import { cn } from '$lib/utils';

  let {
    eyebrow,
    title,
    description,
    icon,
    stats = [],
    badges,
    titleActions,
    actions,
    class: className,
  }: {
    eyebrow: string;
    title: string;
    description?: string | null;
    icon?: Component;
    stats?: Array<{ label: string; value: string | number }>;
    badges?: Snippet;
    titleActions?: Snippet;
    actions?: Snippet;
    class?: string;
  } = $props();

  const Icon = $derived(icon);
</script>

<header
  class={cn(
    'flex shrink-0 flex-col gap-3 pb-3',
    className,
  )}
>
  <div class="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
    <div class="flex min-w-0 items-center gap-3">
      {#if Icon}
        <span
          class="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted text-muted-foreground"
        >
          <Icon class="size-4" />
        </span>
      {/if}

      <div class="min-w-0">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <span class="text-micro font-medium text-muted-foreground">
            {eyebrow}
          </span>
          {@render badges?.()}
        </div>
        <div class="mt-1 flex min-w-0 items-center gap-2">
          <h1 class="min-w-0 truncate text-title-lg font-medium tracking-tight-title text-foreground">{title}</h1>
          {@render titleActions?.()}
        </div>
        {#if description}
          <p class="mt-0.5 truncate font-mono text-caption text-muted-foreground" title={description}>
            {description}
          </p>
        {/if}
      </div>
    </div>

    {#if actions}
      <div class="flex shrink-0 items-center gap-2">
        {@render actions()}
      </div>
    {/if}
  </div>

  {#if stats.length > 0}
    <dl class="grid min-w-0 grid-cols-2 gap-x-4 gap-y-2 sm:flex sm:flex-wrap sm:items-center">
      {#each stats as stat, index (stat.label)}
        <div
          class="flex min-w-0 items-baseline gap-2 {index > 0
            ? 'sm:ml-4 sm:border-l sm:border-border sm:pl-4'
            : ''}"
        >
          <dt class="whitespace-nowrap text-caption text-muted-foreground">{stat.label}</dt>
          <dd class="truncate font-mono text-label font-medium tabular-nums text-foreground">
            {stat.value}
          </dd>        </div>
      {/each}
    </dl>
  {/if}
</header>
