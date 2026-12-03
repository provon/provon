<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '$lib/utils';
  import { Button } from '$lib/components/ui/button';
  import X from '@lucide/svelte/icons/x';

  let {
    title,
    badge,
    onClose,
    actions,
    class: className,
  }: {
    title: string;
    /** Optional leading badge/status snippet (e.g. an id chip). */
    badge?: Snippet;
    /** When provided, renders a trailing close button (drawer usage). */
    onClose?: () => void;
    /** Extra trailing actions rendered before the close button. */
    actions?: Snippet;
    class?: string;
  } = $props();
</script>

<div
  class={cn(
    'flex h-12 min-h-12 max-h-12 flex-none items-center justify-between border-b border-border bg-muted/50 px-5',
    className,
  )}
>
  <div class="flex min-w-0 items-center gap-3">
    {@render badge?.()}
    <span class="truncate text-subhead font-medium text-foreground">{title}</span>  </div>

  {#if actions || onClose}
    <div class="flex shrink-0 items-center gap-1.5">
      {@render actions?.()}
      {#if onClose}
        <Button
          variant="ghost"
          size="icon"
          class="size-8 text-muted-foreground hover:text-foreground"
          onclick={onClose}
        >
          <X class="size-4" />
        </Button>
      {/if}
    </div>
  {/if}
</div>
