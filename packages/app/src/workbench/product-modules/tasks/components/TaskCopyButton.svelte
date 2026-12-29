<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import { cn } from '$lib/utils';

  let {
    text,
    label = 'Copy',
    showText = false,
    class: className = '',
  }: {
    text: string;
    label?: string;
    showText?: boolean;
    class?: string;
  } = $props();

  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function copy(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        copied = false;
        timer = null;
      }, 1500);
    } catch {
      copied = false;
    }
  }
</script>

<button
  type="button"
  class={cn(
    'inline-flex shrink-0 items-center justify-center gap-1 rounded-full text-caption text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none',
    showText ? 'h-6 px-1.5' : 'size-6',
    className,
  )}
  aria-label={copied ? 'Copied' : label}
  title={copied ? 'Copied' : label}
  onclick={(event) => {
    event.stopPropagation();
    void copy();
  }}
>
  {#if copied}
    <Check class="size-3.5" aria-hidden="true" />
  {:else}
    <Copy class="size-3.5" aria-hidden="true" />
  {/if}
  {#if showText}
    <span>{copied ? 'Copied' : 'Copy'}</span>
  {/if}
</button>
