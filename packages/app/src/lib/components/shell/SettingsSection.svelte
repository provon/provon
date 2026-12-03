<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '$lib/utils/cn';

  let {
    title,
    description,
    meta,
    actions,
    heading = 'h2',
    class: className,
    children,
    ...rest
  }: {
    title: string;
    description?: string;
    meta?: Snippet;
    actions?: Snippet;
    heading?: 'h1' | 'h2';
    class?: string;
    children: Snippet;
    [key: string]: unknown;
  } = $props();
</script>

<!-- Shared settings section frame: one content column width and one vertical rhythm
     for both the settings overlay and full-page host extension settings. -->
<section class={cn('mx-auto flex w-full max-w-[720px] flex-col gap-6', className)} {...rest}>
  <header class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
    <div class="min-w-0">
      <svelte:element
        this={heading}
        class="text-title-lg font-medium tracking-tight-title text-foreground"
      >
        {title}
      </svelte:element>
      {#if description}
        <p class="mt-1.5 text-body leading-body text-muted-foreground">{description}</p>
      {/if}
      {#if meta}
        <div
          class="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 text-label text-muted-foreground"
        >
          {@render meta()}
        </div>
      {/if}
    </div>
    {#if actions}
      <div class="flex shrink-0 flex-wrap items-center gap-2">
        {@render actions()}
      </div>
    {/if}
  </header>
  {@render children()}
</section>
