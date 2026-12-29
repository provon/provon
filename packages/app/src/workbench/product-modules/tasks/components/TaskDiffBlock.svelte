<script lang="ts">
  import { cn } from '$lib/utils';
  import TaskCopyButton from './TaskCopyButton.svelte';
  import { buildUnifiedHunks, type ToolDiffFile } from './task-tools';

  let {
    files,
    maxLines = 9,
  }: {
    files: ToolDiffFile[];
    maxLines?: number;
  } = $props();

  type DiffRow = { kind: 'path' | 'del' | 'add' | 'context' | 'gap'; text: string };

  let expanded = $state(false);
  let wrapped = $state(false);

  const rows = $derived(buildRows(files));
  const hidden = $derived(rows.length - maxLines);
  const capped = $derived(hidden > 0 && !expanded);
  const headLines = $derived(Math.ceil(maxLines / 2));
  const tailLines = $derived(maxLines - headLines);
  const shownHead = $derived(capped ? rows.slice(0, headLines) : rows);
  const shownTail = $derived(capped ? rows.slice(rows.length - tailLines) : []);
  const copyText = $derived(copyRows(rows));

  function buildRows(input: readonly ToolDiffFile[]): DiffRow[] {
    const result: DiffRow[] = [];
    let previousPath: string | undefined;
    for (const file of input) {
      if (file.path !== previousPath) result.push({ kind: 'path', text: file.path });
      else result.push({ kind: 'gap', text: '⋯' });
      previousPath = file.path;
      const hunks = buildUnifiedHunks(file.oldText, file.newText);
      for (const [index, hunk] of hunks.entries()) {
        if (index > 0) result.push({ kind: 'gap', text: '⋯' });
        for (const line of hunk.lines) {
          result.push({ kind: line.kind, text: line.text });
        }
      }
    }
    return result;
  }

  function copyRows(input: readonly DiffRow[]): string {
    return input
      .map((row) => {
        if (row.kind === 'del') return `- ${row.text}`;
        if (row.kind === 'add') return `+ ${row.text}`;
        if (row.kind === 'context') return `  ${row.text}`;
        return row.text;
      })
      .join('\n');
  }

  function rowClass(kind: DiffRow['kind']): string {
    switch (kind) {
      case 'path':
        return 'px-3 py-0.5 font-sans text-caption font-medium text-muted-foreground';
      case 'gap':
        return 'px-3 text-muted-foreground';
      case 'add':
        return 'bg-success-muted px-3 text-success-muted-foreground';
      case 'del':
        return 'bg-destructive-muted px-3 text-destructive-muted-foreground';
      default:
        return 'px-3 text-foreground';
    }
  }
</script>

{#if rows.length > 0}
  <div class="flex flex-col overflow-hidden rounded-md border border-border-subtle bg-muted/10">
    <div class="flex items-center justify-between gap-2 border-b border-border-subtle bg-muted/40 px-3 py-1.5">
      <span class="font-mono text-micro text-muted-foreground">Diff</span>
      <div class="flex items-center gap-1">
        <TaskCopyButton text={copyText} label="Copy diff" showText />
        <button
          type="button"
          class="inline-flex h-6 items-center rounded-full px-1.5 text-caption text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          aria-pressed={wrapped}
          onclick={() => (wrapped = !wrapped)}
        >
          {wrapped ? 'No wrap' : 'Wrap'}
        </button>
      </div>
    </div>
    <div
      class={cn(
        'px-0 py-1.5 font-mono text-caption leading-5',
        wrapped ? 'whitespace-pre-wrap break-all' : 'overflow-x-auto whitespace-pre',
      )}
    >
      {#each shownHead as row, index (index)}
        <div class={rowClass(row.kind)}>{row.text}</div>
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
      {#each shownTail as row, index (index)}
        <div class={rowClass(row.kind)}>{row.text}</div>
      {/each}
    </div>
  </div>
{/if}
