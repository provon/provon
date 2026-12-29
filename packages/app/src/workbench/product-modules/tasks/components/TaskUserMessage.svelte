<script lang="ts">
  import type { AgentTaskAttachment } from '@provon/tasks/tasks';
  import TaskAttachmentGallery from './TaskAttachmentGallery.svelte';
  import TaskCopyButton from './TaskCopyButton.svelte';
  import { formatMessageClock } from './task-view';

  let {
    projectId,
    taskId,
    prompt,
    at,
    attachments = [],
  }: {
    projectId: string;
    taskId: string;
    prompt: string;
    at: number;
    attachments?: readonly AgentTaskAttachment[];
  } = $props();
</script>

<div class="group flex flex-col items-end gap-1.5">
  {#if prompt.trim().length > 0}
    <div
      class="max-w-[85%] rounded-2xl bg-muted px-4 py-2.5 text-body leading-body whitespace-pre-wrap break-words text-foreground"
    >
      {prompt}
    </div>
  {/if}
  {#if attachments.length > 0}
    <TaskAttachmentGallery {projectId} {taskId} {attachments} />
  {/if}
  <div
    class="flex items-center gap-1.5 text-caption text-muted-foreground transition-opacity focus-within:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
  >
    <span>{formatMessageClock(at)}</span>
    {#if prompt.trim().length > 0}
      <TaskCopyButton text={prompt} label="Copy prompt" />
    {/if}
  </div>
</div>
