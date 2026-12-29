<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';

  let {
    title,
    backHref,
    backLabel = 'Back',
    onBack,
    icon,
    badges,
    metadata,
    actions,
  }: {
    title: string;
    /** Omit for top-level pages that have no parent list to return to. */
    backHref?: string;
    backLabel?: string;
    /** In-overlay drill-in: render a button that returns to the parent view. */
    onBack?: () => void;
    icon: Snippet;
    badges?: Snippet;
    metadata: Snippet;
    actions?: Snippet;
  } = $props();
</script>

<!--
  Detail page identity row. Vertical rhythm belongs to the page frame
  (PageStack): this header adds no vertical padding, so every page keeps the
  same nav → header and header → body spacing.
-->
<div class="flex shrink-0 items-center gap-3 px-1" data-window-chrome-leading data-window-chrome-row>
  <div class="flex min-w-0 flex-1 items-start gap-2.5">
    {#if onBack}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        class="mt-0.5 size-8 shrink-0 rounded-full text-muted-foreground hover:bg-muted/60 hover:text-foreground"
        aria-label={backLabel}
        onclick={onBack}
      >
        <ChevronLeft class="size-3.5" />
      </Button>
    {:else if backHref}
      <Button
        href={backHref}
        variant="ghost"
        size="icon"
        class="mt-0.5 size-8 shrink-0 rounded-full text-muted-foreground hover:bg-muted/60 hover:text-foreground"
        aria-label={backLabel}
      >
        <ChevronLeft class="size-3.5" />
      </Button>
    {/if}
    <span
      class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
    >
      {@render icon()}
    </span>
    <div class="min-w-0 flex-1">
      <div class="flex min-w-0 flex-nowrap items-center gap-x-2">
        <h1 class="min-w-0 truncate text-title-lg font-medium leading-tight tracking-tight-title">
          {title}
        </h1>
        {#if badges}
          <div class="hidden shrink-0 items-center gap-2 md:flex">
            {@render badges()}
          </div>
        {/if}
      </div>
      <div
        class="mt-1 flex min-w-0 flex-nowrap items-center gap-x-1.5 whitespace-nowrap text-caption text-muted-foreground"
      >
        {@render metadata()}
      </div>
    </div>
  </div>
  {#if actions}
    <div class="flex shrink-0 flex-nowrap items-center gap-1">
      {@render actions()}
    </div>
  {/if}
</div>
