<script lang="ts">
  import type { AgentTaskAttachment } from '@provon/tasks/tasks';
  import ImagePreview from '$lib/components/image-preview/ImagePreview.svelte';
  import type { ImagePreviewItem } from '$lib/components/image-preview/image-preview';
  import { cn } from '$lib/utils';
  import { taskAttachmentUrl } from './task-thread';

  let {
    projectId,
    taskId,
    attachments,
    class: className = '',
  }: {
    projectId: string;
    taskId: string;
    attachments: readonly AgentTaskAttachment[];
    class?: string;
  } = $props();

  let previewIndex = $state<number | null>(null);
  const previewItems = $derived<ImagePreviewItem[]>(
    attachments.map((attachment) => ({
      url: taskAttachmentUrl({ projectId, taskId, attachmentId: attachment.id }),
      filename: attachment.filename,
    })),
  );
</script>

{#if attachments.length > 0}
  <div class={cn('flex flex-wrap gap-2', className)}>
    {#each attachments as attachment, index (attachment.id)}
      <button
        type="button"
        class="block cursor-zoom-in overflow-hidden rounded-lg border border-border-subtle bg-muted/30 p-0 transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        title={attachment.filename ?? 'Preview image'}
        aria-label={`Preview ${attachment.filename ?? 'image'}`}
        onclick={() => (previewIndex = index)}
      >
        <img
          src={taskAttachmentUrl({ projectId, taskId, attachmentId: attachment.id })}
          alt={attachment.filename ?? 'Task image'}
          loading="lazy"
          class="block max-h-44 max-w-full object-contain"
        />
      </button>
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
