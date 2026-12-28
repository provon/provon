<script lang="ts">
  import TaskCopyButton from './TaskCopyButton.svelte';
  import { formatMessageClock } from './task-view';

  let { prompt, at }: { prompt: string; at: number } = $props();
</script>

<div class="flex flex-col items-end gap-1.5">
  <div
    class="max-w-[82%] rounded-lg rounded-br-sm border border-border/70 bg-muted/60 px-3.5 py-2.5 text-body leading-body whitespace-pre-wrap break-words text-foreground"
  >
    {prompt}
  </div>
  <div class="flex items-center gap-1.5 text-caption text-muted-foreground">
    <span>{formatMessageClock(at)}</span>
    <TaskCopyButton text={prompt} label="Copy prompt" />
  </div>
</div>
