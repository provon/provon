<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import TaskCopyButton from './TaskCopyButton.svelte';
  import type { ToolCard } from './task-tools';

  let { card }: { card: Extract<ToolCard, { kind: 'search' }> } = $props();

  const MAX_LINES = 8;
  let expanded = $state(false);
  let collapsedFiles = $state<ReadonlySet<number>>(new Set());

  type SearchRow =
    | { type: 'file'; path: string; count: number; index: number; collapsed: boolean }
    | { type: 'match'; lineNumber: number; line: string; fileIndex: number; index: number }
    | { type: 'path'; path: string };

  const rows = $derived(buildRows(card, collapsedFiles));
  const shown = $derived(
    card.mode === 'paths'
      ? card.paths.length
      : card.files.reduce((total, file) => total + file.matches.length, 0),
  );
  const summary = $derived(
    card.mode === 'paths'
      ? card.truncated
        ? `Showing ${shown} of ${card.total} paths`
        : `${shown} ${shown === 1 ? 'path' : 'paths'}`
      : card.truncated
        ? `Showing ${shown} of ${card.total} matches · ${card.files.length} files`
        : `${shown} ${shown === 1 ? 'match' : 'matches'} · ${card.files.length} files`,
  );
  const hidden = $derived(rows.length - MAX_LINES);
  const capped = $derived(hidden > 0 && !expanded);
  const headLines = $derived(Math.ceil(MAX_LINES / 2));
  const tailLines = $derived(MAX_LINES - headLines);
  const shownHead = $derived(capped ? rows.slice(0, headLines) : rows);
  const shownTail = $derived(capped ? rows.slice(rows.length - tailLines) : []);
  const copyText = $derived(buildCopyText(card));

  function buildRows(
    value: Extract<ToolCard, { kind: 'search' }>,
    collapsed: ReadonlySet<number>,
  ): SearchRow[] {
    if (value.mode === 'paths') return value.paths.map((path) => ({ type: 'path', path }));
    const result: SearchRow[] = [];
    value.files.forEach((file, fileIndex) => {
      const isCollapsed = collapsed.has(fileIndex);
      result.push({
        type: 'file',
        path: file.path,
        count: file.matches.length,
        index: fileIndex,
        collapsed: isCollapsed,
      });
      if (isCollapsed) return;
      for (const match of file.matches) {
        result.push({
          type: 'match',
          lineNumber: match.lineNumber,
          line: match.line,
          fileIndex,
          index: result.length,
        });
      }
    });
    return result;
  }

  function buildCopyText(value: Extract<ToolCard, { kind: 'search' }>): string {
    if (value.mode === 'paths') return value.paths.join('\n');
    return value.files
      .map((file) =>
        [file.path, ...file.matches.map((match) => `${match.lineNumber}: ${match.line}`)].join('\n'),
      )
      .join('\n\n');
  }

  function toggleFile(index: number): void {
    const next = new Set(collapsedFiles);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    collapsedFiles = next;
  }

  function rowKey(row: SearchRow, index: number): string {
    if (row.type === 'file') return `file:${row.index}`;
    if (row.type === 'match') return `match:${row.fileIndex}:${row.lineNumber}:${index}`;
    return `path:${index}:${row.path}`;
  }
</script>

{#snippet searchRow(row: SearchRow, index: number)}
  {#if row.type === 'file'}
    <button
      type="button"
      class="flex w-full items-center gap-1 px-3 py-0.5 text-left font-sans text-caption text-foreground transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
      aria-expanded={!row.collapsed}
      onclick={() => toggleFile(row.index)}
    >
      {#if row.collapsed}
        <ChevronRight class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      {:else}
        <ChevronDown class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      {/if}
      <span class="min-w-0 flex-1 truncate">{row.path}</span>
      <span class="shrink-0 text-muted-foreground">{row.count}</span>
    </button>
  {:else if row.type === 'match'}
    <div class="px-3 whitespace-pre-wrap break-all">
      <span class="text-muted-foreground">{row.lineNumber}: </span>{row.line}
    </div>
  {:else}
    <div class="px-3 whitespace-pre-wrap break-all">{row.path}</div>
  {/if}
{/snippet}

<div class="flex flex-col overflow-hidden rounded-md border border-border-subtle bg-muted/10">
  <div class="flex items-center justify-between gap-2 border-b border-border-subtle bg-muted/40 px-3 py-1.5">
    <span class="text-caption text-muted-foreground">{summary}</span>
    {#if rows.length > 0}
      <TaskCopyButton text={copyText} label="Copy results" showText />
    {/if}
  </div>
  {#if rows.length === 0}
    <div class="px-3 py-2 text-caption text-muted-foreground">No results</div>
  {:else}
    <div class="py-1.5 font-mono text-caption leading-5">
      {#each shownHead as row, index (rowKey(row, index))}
        {@render searchRow(row, index)}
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
      {#each shownTail as row, index (rowKey(row, index + shownHead.length))}
        {@render searchRow(row, index + shownHead.length)}
      {/each}
    </div>
  {/if}
</div>
