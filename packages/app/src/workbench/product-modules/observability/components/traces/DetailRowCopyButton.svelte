<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import { Button } from '$lib/components/ui/button';

  let {
    copied = false,
    hasTrailingControl = true,
    label,
    onclick,
  }: {
    copied?: boolean;
    hasTrailingControl?: boolean;
    label: string;
    onclick: () => void;
  } = $props();
</script>

<span
  class="detail-row-copy-slot {hasTrailingControl ? 'detail-row-copy-slot-before-control' : ''} {copied ? 'detail-row-copy-slot-visible' : ''}"
>
  <Button
    variant="ghost"
    size="icon-xs"
    class="detail-row-copy text-muted-foreground hover:bg-transparent hover:text-foreground {copied ? 'text-success' : ''}"
    title={copied ? 'Copied' : label}
    aria-label={copied ? `${label.replace(/^Copy /, '')} copied` : label}
    {onclick}
  >
    {#if copied}
      <Check class="size-3 text-success" />
    {:else}
      <Copy class="size-3" />
    {/if}
  </Button>
</span>

<style>
  :global(.detail-row-copy-slot) {
    display: inline-flex;
    width: 1.25rem;
    min-width: 1.25rem;
    flex: 0 0 1.25rem;
    pointer-events: none;
    opacity: 0;
    transition: opacity 120ms ease;
  }

  :global(.detail-row-copy-slot-before-control) {
    margin-right: 0.125rem;
  }

  :global(.detail-copy-row:hover .detail-row-copy-slot),
  :global(.detail-copy-row:focus-within .detail-row-copy-slot),
  :global(.detail-row-copy-slot-visible) {
    pointer-events: auto;
    opacity: 1;
  }

  @media (hover: none), (pointer: coarse) {
    :global(.detail-row-copy-slot) {
      pointer-events: auto;
      opacity: 1;
    }
  }
</style>
