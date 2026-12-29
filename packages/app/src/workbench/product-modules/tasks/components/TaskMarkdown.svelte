<script lang="ts">
  import ImagePreview from '$lib/components/image-preview/ImagePreview.svelte';
  import type { ImagePreviewItem } from '$lib/components/image-preview/image-preview';
  import { renderSafeMarkdown } from '$lib/utils/markdown';
  import { cn } from '$lib/utils';

  let {
    text,
    compact = false,
    class: className = '',
  }: { text: string; compact?: boolean; class?: string } = $props();

  let containerEl = $state<HTMLDivElement | null>(null);
  let previewGallery = $state<{ items: ImagePreviewItem[]; index: number } | null>(null);

  function handleContainerClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLImageElement)) return;
    const container = containerEl;
    if (!container) return;
    const images = [...container.querySelectorAll('img')].filter(
      (image) => (image.currentSrc || image.src).length > 0,
    );
    const index = images.indexOf(target);
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    previewGallery = {
      items: images.map((image) => ({
        url: image.currentSrc || image.src,
        filename: image.alt.trim() || null,
      })),
      index,
    };
  }

  $effect(() => {
    const el = containerEl;
    if (!el) return;
    el.addEventListener('click', handleContainerClick);
    return () => el.removeEventListener('click', handleContainerClick);
  });
</script>

<div bind:this={containerEl} class={cn('task-markdown', compact && 'task-markdown-compact', className)}>
  {@html renderSafeMarkdown(text)}
</div>

{#if previewGallery}
  <ImagePreview
    items={previewGallery.items}
    initialIndex={previewGallery.index}
    onClose={() => (previewGallery = null)}
  />
{/if}

<style>
  .task-markdown {
    color: var(--foreground);
    font-size: var(--text-body);
    line-height: 1.6;
    overflow-wrap: anywhere;
  }

  .task-markdown-compact {
    color: var(--muted-foreground);
    font-size: var(--text-label);
    line-height: var(--text-label--line-height);
  }

  .task-markdown-compact :global(code) {
    font-size: var(--text-caption);
    line-height: var(--text-caption--line-height);
  }

  .task-markdown :global(p) {
    margin: 0;
  }

  .task-markdown :global(p + p),
  .task-markdown :global(p + ul),
  .task-markdown :global(p + ol),
  .task-markdown :global(ul + p),
  .task-markdown :global(ol + p),
  .task-markdown :global(pre + p) {
    margin-top: 0.5rem;
  }

  .task-markdown :global(ul),
  .task-markdown :global(ol) {
    margin: 0.5rem 0 0;
    padding-left: 1.25rem;
  }

  .task-markdown :global(ul) {
    list-style: disc;
  }

  .task-markdown :global(ol) {
    list-style: decimal;
  }

  .task-markdown :global(li + li) {
    margin-top: 0.25rem;
  }

  .task-markdown :global(a) {
    color: var(--primary);
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .task-markdown :global(code) {
    border-radius: var(--radius-sm);
    background: var(--muted);
    padding: 0.125rem 0.3rem;
    font-family: var(--font-mono);
    font-size: var(--text-caption);
    line-height: var(--text-caption--line-height);
  }

  .task-markdown :global(pre) {
    margin: 0.5rem 0 0;
    overflow-x: auto;
    border-radius: var(--radius-md);
    background: var(--muted);
    padding: 0.75rem;
  }

  .task-markdown :global(pre code) {
    background: transparent;
    padding: 0;
  }

  .task-markdown :global(img) {
    cursor: zoom-in;
  }

  .task-markdown :global(blockquote) {
    margin: 0.5rem 0 0;
    border-left: 2px solid var(--border);
    padding-left: 0.75rem;
    color: var(--muted-foreground);
  }

  .task-markdown :global(h1),
  .task-markdown :global(h2),
  .task-markdown :global(h3),
  .task-markdown :global(h4) {
    margin: 0.75rem 0 0;
    font-size: var(--text-subhead);
    font-weight: 500;
  }

  .task-markdown :global(table) {
    margin-top: 0.5rem;
    border-collapse: collapse;
  }

  .task-markdown :global(th),
  .task-markdown :global(td) {
    border: 1px solid var(--border);
    padding: 0.25rem 0.5rem;
    text-align: left;
  }
</style>
