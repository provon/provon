<script lang="ts">
  import { onDestroy } from 'svelte';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import { toast } from 'svelte-sonner';
  import { Button } from '$lib/components/ui/button';
  import { EMPTY_TABLE_VALUE } from './cell-renderers';
  import JsonValueRenderer from './JsonValueRenderer.svelte';
  import {
    formattedJsonContent,
    parseJsonContent,
    sourcePreviewText,
    summaryMeta,
  } from './json-rendering';

  let {
    value,
  }: {
    value: string | null | undefined;
  } = $props();

  let rootRef: HTMLDivElement | null = $state(null);
  let copied = $state(false);
  let pinnedMinHeight: number | null = $state(null);
  let copiedTimer: number | null = null;

  const sourceText = $derived(sourcePreviewText(value));
  const parsed = $derived(parseJsonContent(sourceText));
  const prettyText = $derived(formattedJsonContent(parsed));
  const previewMeta = $derived(summaryMeta(parsed, sourceText));

  $effect(() => {
    sourceText;
    pinnedMinHeight = null;
  });

  onDestroy(() => {
    if (copiedTimer !== null) window.clearTimeout(copiedTimer);
  });

  async function copyPreview(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    if (!prettyText || prettyText === EMPTY_TABLE_VALUE) return;
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Select the preview and copy it manually.');
      return;
    }

    try {
      await navigator.clipboard.writeText(prettyText);
      copied = true;
      if (copiedTimer !== null) window.clearTimeout(copiedTimer);
      copiedTimer = window.setTimeout(() => {
        copied = false;
        copiedTimer = null;
      }, 1200);
    } catch {
      toast.error('Clipboard permission was denied. Select the preview and copy it manually.');
    }
  }

  function pinCurrentPopoverHeight(): void {
    const visibleHeight = rootRef?.parentElement?.getBoundingClientRect().height ?? rootRef?.getBoundingClientRect().height;
    if (!visibleHeight || !Number.isFinite(visibleHeight)) return;
    pinnedMinHeight = Math.max(pinnedMinHeight ?? 0, Math.ceil(visibleHeight));
  }

  function pinBeforeNodeToggle(event: PointerEvent | KeyboardEvent): void {
    if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
    pinCurrentPopoverHeight();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions - this boundary only prevents table row activation while preview controls are used. -->
<div
  bind:this={rootRef}
  class="json-hover-preview"
  style:min-height={pinnedMinHeight === null ? undefined : `${pinnedMinHeight}px`}
  onclick={(event) => event.stopPropagation()}
  onkeydown={(event) => event.stopPropagation()}
>
  <div class="json-toolbar">
    <span class="json-toolbar-meta">{previewMeta}</span>
    <div class="json-actions">
      <Button variant="ghost" size="xs" class="json-action" disabled={sourceText === EMPTY_TABLE_VALUE} title="Copy preview" onclick={copyPreview}>
        {#if copied}
          <Check class="size-3" />
        {:else}
          <Copy class="size-3" />
        {/if}
        Copy
      </Button>
    </div>
  </div>
  <div class="json-body">
    <JsonValueRenderer
      content={parsed}
      presentation="tree"
      maxHeight="none"
      onBeforeNodeToggle={pinBeforeNodeToggle}
    />
  </div>
</div>

<style>
  .json-hover-preview {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace;
    overflow: visible;
    color: var(--foreground);
    background: var(--popover);
    border-radius: 0.75rem;
  }

  .json-toolbar {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 0.375rem;
    border-bottom: 1px solid color-mix(in oklab, var(--border) 72%, transparent);
    background: color-mix(in oklab, var(--muted) 28%, var(--popover));
    padding: 0.2rem 0.375rem;
  }

  .json-toolbar-meta {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    color: var(--muted-foreground);
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
    font-size: 10.5px;
    line-height: 1.2;
  }

  .json-actions {
    display: flex;
    flex: 0 0 auto;
    justify-content: flex-end;
    gap: 0.125rem;
  }

  :global(.json-action) {
    height: 1.3rem;
    gap: 0.25rem;
    border-radius: 0.3rem;
    padding-inline: 0.35rem;
    font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
    font-size: 10.5px;
    color: var(--muted-foreground);
  }

  :global(.json-action:hover) {
    color: var(--foreground);
  }

  .json-body {
    padding: 0.3rem 0.4rem 0.4rem;
  }
</style>
