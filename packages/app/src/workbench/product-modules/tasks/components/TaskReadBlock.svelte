<script lang="ts">
  import { cn } from '$lib/utils';
  import TaskCopyButton from './TaskCopyButton.svelte';

  let {
    label,
    lines,
    totalLines,
    maxLines = 8,
  }: {
    label: string;
    lines: readonly { number: number; text: string }[];
    totalLines: number;
    maxLines?: number;
  } = $props();

  let expanded = $state(false);
  let wrapped = $state(false);

  const hidden = $derived(lines.length - maxLines);
  const capped = $derived(hidden > 0 && !expanded);
  const headLines = $derived(Math.ceil(maxLines / 2));
  const tailLines = $derived(maxLines - headLines);
  const shownHead = $derived(capped ? lines.slice(0, headLines) : lines);
  const shownTail = $derived(capped ? lines.slice(lines.length - tailLines) : []);
  const windowed = $derived(lines.length < totalLines);
  const raw = $derived(lines.map((line) => line.text).join('\n'));
</script>

<div class="flex flex-col overflow-hidden rounded-md border border-border-subtle bg-muted/10">
  <div class="flex items-center gap-2 border-b border-border-subtle bg-muted/40 px-3 py-1.5">
    <span class="min-w-0 flex-1 truncate font-mono text-caption text-muted-foreground">{label}</span>
    {#if windowed}
      <span class="shrink-0 text-caption text-muted-foreground">
        Showing {lines.length} of {totalLines} lines
      </span>
    {/if}
    {#if lines.length > 0}
      <TaskCopyButton text={raw} label="Copy file content" showText />
    {/if}
    <button
      type="button"
      class="inline-flex h-6 items-center rounded-full px-1.5 text-caption text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
      aria-pressed={wrapped}
      onclick={() => (wrapped = !wrapped)}
    >
      {wrapped ? 'No wrap' : 'Wrap'}
    </button>
  </div>
  <div
    class={cn(
      'px-0 py-1.5 font-mono text-caption leading-5',
      wrapped ? 'whitespace-pre-wrap break-all' : 'overflow-x-auto whitespace-pre',
    )}
  >
    {#each shownHead as line (line.number)}
      <div class="flex min-h-5">
        <span class="w-12 shrink-0 select-none pr-2 text-right text-muted-foreground" aria-hidden="true">
          {line.number}
        </span>
        <span class="min-w-0 flex-1 pr-3 text-foreground">{line.text}</span>
      </div>
    {/each}
    {#if hidden > 0}
      <button
        type="button"
        class="my-1 ml-3 inline-flex rounded-sm px-1 text-caption text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        aria-expanded={expanded}
        onclick={() => (expanded = !expanded)}
      >
        {expanded ? 'Collapse' : `… ${hidden} more lines`}
      </button>
    {/if}
    {#each shownTail as line (line.number)}
      <div class="flex min-h-5">
        <span class="w-12 shrink-0 select-none pr-2 text-right text-muted-foreground" aria-hidden="true">
          {line.number}
        </span>
        <span class="min-w-0 flex-1 pr-3 text-foreground">{line.text}</span>
      </div>
    {/each}
  </div>
</div>
