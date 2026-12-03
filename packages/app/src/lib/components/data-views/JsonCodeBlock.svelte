<script lang="ts">
  import { onDestroy } from 'svelte';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import { toast } from 'svelte-sonner';
  import { Button } from '$lib/components/ui/button';
  import { cn } from '$lib/utils';
  import JsonValueRenderer from './JsonValueRenderer.svelte';
  import { formatJsonSource, formattedJsonContent, parseJsonContent } from './json-rendering';

  type Variant = 'card' | 'inline';
  type Presentation = 'tree' | 'code';

  let {
    value,
    title = null,
    copyTitle = null,
    copyable = false,
    maxHeight = '320px',
    variant = 'inline',
    presentation = 'tree',
    class: className = '',
    preClass = '',
  }: {
    value: unknown;
    title?: string | null;
    copyTitle?: string | null;
    copyable?: boolean;
    maxHeight?: string;
    variant?: Variant;
    presentation?: Presentation;
    class?: string;
    preClass?: string;
  } = $props();

  let copied = $state(false);
  let copiedTimer: number | null = null;

  const content = $derived(parseJsonContent(formatJsonSource(value)));
  const formattedValue = $derived(formattedJsonContent(content));
  const resolvedCopyTitle = $derived(copyTitle ?? (title ? `Copy ${title}` : 'Copy JSON'));

  onDestroy(() => {
    if (copiedTimer !== null) window.clearTimeout(copiedTimer);
  });

  async function copyValue(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Select the content and copy it manually.');
      return;
    }

    try {
      await navigator.clipboard.writeText(formattedValue);
      copied = true;
      if (copiedTimer !== null) window.clearTimeout(copiedTimer);
      copiedTimer = window.setTimeout(() => {
        copied = false;
        copiedTimer = null;
      }, 1500);
    } catch {
      toast.error('Clipboard permission was denied. Select the content and copy it manually.');
    }
  }
</script>

<div
  class={cn(
    variant === 'card'
      ? 'group relative flex flex-col rounded-lg border border-border bg-card shadow-none transition-colors hover:bg-sidebar-accent/20'
      : 'overflow-hidden rounded-lg border border-border bg-card',
    className,
  )}
>
  {#if title || copyable}
    <div class={cn('flex items-center justify-between border-b border-border', variant === 'card' ? 'bg-background px-3 py-2' : 'bg-background px-3 py-2')}>
      {#if title}
        <span class={cn('font-medium text-muted-foreground', variant === 'card' ? 'text-label' : 'text-caption')}>{title}</span>
      {:else}
        <span></span>
      {/if}

      {#if copyable}
        <Button
          variant="ghost"
          size="icon"
          class="size-6 rounded-lg border border-border bg-card text-muted-foreground shadow-none transition-colors hover:bg-sidebar-accent hover:text-foreground"
          title={resolvedCopyTitle}
          onclick={copyValue}
        >
          {#if copied}
            <Check class="size-3 text-success" />
          {:else}
            <Copy class="size-3" />
          {/if}
        </Button>
      {/if}
    </div>
  {/if}

  <div class={cn('relative flex-1 overflow-hidden', variant === 'card' ? 'bg-background p-3' : '')}>
    <JsonValueRenderer
      {content}
      presentation={presentation}
      maxHeight={maxHeight}
      class={cn(variant === 'card' ? 'text-foreground' : 'p-2 text-caption', preClass)}
      preClass={cn(variant === 'card' ? 'text-caption text-foreground' : 'p-2 text-caption', preClass)}
    />
  </div>
</div>
