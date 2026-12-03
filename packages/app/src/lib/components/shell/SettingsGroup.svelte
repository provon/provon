<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '$lib/utils/cn';

  let {
    title,
    description,
    actions,
    heading = 'h3',
    class: className,
    children,
    ...rest
  }: {
    title?: string;
    description?: string;
    actions?: Snippet;
    heading?: 'h2' | 'h3';
    class?: string;
    children: Snippet;
    [key: string]: unknown;
  } = $props();
</script>

<!-- Group inside a settings section: flat heading + rows, no card container. -->
<section class={cn('flex w-full flex-col gap-4', className)} {...rest}>
  {#if title || actions}
    <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div class="min-w-0">
        {#if title}
          <svelte:element this={heading} class="text-subhead font-medium text-foreground">
            {title}
          </svelte:element>
        {/if}
        {#if description}
          <p class="mt-1 text-label text-muted-foreground">{description}</p>
        {/if}
      </div>
      {#if actions}
        <div class="flex shrink-0 flex-wrap items-center gap-2">
          {@render actions()}
        </div>
      {/if}
    </div>
  {/if}
  {@render children()}
</section>
