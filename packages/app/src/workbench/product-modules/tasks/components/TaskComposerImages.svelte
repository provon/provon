<script lang="ts">
  import X from '@lucide/svelte/icons/x';
  import ImagePreview from '$lib/components/image-preview/ImagePreview.svelte';
  import type { ImagePreviewItem } from '$lib/components/image-preview/image-preview';
  import { cn } from '$lib/utils';
  import type { PendingTaskImage } from './task-composer-images.svelte';

  let {
    images,
    disabled = false,
    onRemove,
    class: className = '',
  }: {
    images: readonly PendingTaskImage[];
    disabled?: boolean;
    onRemove: (id: string) => void;
    class?: string;
  } = $props();

  let previewIndex = $state<number | null>(null);
  const previewItems = $derived<ImagePreviewItem[]>(
    images.map((image) => ({ url: image.previewUrl, filename: image.file.name })),
  );
</script>

{#if images.length > 0}
  <div class={cn('flex flex-wrap gap-2', className)}>
    {#each images as image, index (image.id)}
      <div class="relative size-16 overflow-hidden rounded-lg border border-border-subtle bg-muted">
        <button
          type="button"
          class="block size-full cursor-zoom-in focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          aria-label={`Preview ${image.file.name}`}
          title={image.file.name}
          onclick={() => (previewIndex = index)}
        >
          <img src={image.previewUrl} alt={image.file.name} class="size-full object-cover" />
        </button>
        <button
          type="button"
          class="absolute right-1 top-1 inline-flex size-5 items-center justify-center rounded-full bg-foreground/75 text-background shadow-sm transition-colors hover:bg-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
          aria-label={`Remove ${image.file.name}`}
          title={`Remove ${image.file.name}`}
          disabled={disabled}
          onclick={() => onRemove(image.id)}
        >
          <X class="size-3" aria-hidden="true" />
        </button>
      </div>
    {/each}
  </div>
{/if}

{#if previewIndex !== null}
  <ImagePreview
    items={previewItems}
    initialIndex={previewIndex}
    onClose={() => (previewIndex = null)}
  />
{/if}
