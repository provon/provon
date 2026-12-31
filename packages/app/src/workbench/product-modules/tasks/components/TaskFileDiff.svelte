<script lang="ts">
  import type { TaskChangedFile } from '@provon/tasks/tasks';
  import { cn } from '$lib/utils';
  import { parseUnifiedDiff, type UnifiedDiffHunk } from './task-tools';

  let {
    file,
    split,
    wrap,
  }: {
    file: TaskChangedFile;
    split: boolean;
    wrap: boolean;
  } = $props();

  const MAX_RENDERED_LINES = 5000;

  interface SplitCell {
    no: number;
    text: string;
    kind: 'del' | 'add' | 'context';
  }

  interface SplitRow {
    left?: SplitCell;
    right?: SplitCell;
  }

  const hunks = $derived.by(() => (file.diff ? parseUnifiedDiff(file.diff) : []));
  const hasAdditions = $derived(
    hunks.some((hunk) => hunk.lines.some((line) => line.kind === 'add')),
  );
  const hasDeletions = $derived(
    hunks.some((hunk) => hunk.lines.some((line) => line.kind === 'del')),
  );
  const useSplit = $derived(split && hasAdditions && hasDeletions);
  const rendered = $derived(capHunks(hunks, MAX_RENDERED_LINES));
  const note = $derived(diffNote(file, hunks));

  function capHunks(
    input: UnifiedDiffHunk[],
    maxLines: number,
  ): { hunks: UnifiedDiffHunk[]; truncated: boolean; limit: number } {
    let budget = maxLines;
    const kept: UnifiedDiffHunk[] = [];
    for (const hunk of input) {
      if (budget <= 0) return { hunks: kept, truncated: true, limit: maxLines };
      kept.push(
        hunk.lines.length <= budget ? hunk : { ...hunk, lines: hunk.lines.slice(0, budget) },
      );
      budget -= Math.min(budget, hunk.lines.length);
    }
    return {
      hunks: kept,
      truncated: input.some((hunk, index) => kept[index] !== hunk),
      limit: maxLines,
    };
  }

  function diffNote(value: TaskChangedFile, parsed: UnifiedDiffHunk[]): string | null {
    if (!value.diff) return null;
    if (value.diff.includes('--- /dev/null')) return 'Created in this turn';
    if (value.diff.includes('+++ /dev/null')) return 'Deleted in this turn';
    if (parsed.length === 0) return 'Both sides hold the same lines';
    return null;
  }

  function splitRows(hunk: UnifiedDiffHunk): SplitRow[] {
    const rows: SplitRow[] = [];
    let deletions: SplitCell[] = [];
    let additions: SplitCell[] = [];
    const flush = (): void => {
      const count = Math.max(deletions.length, additions.length);
      for (let index = 0; index < count; index += 1) {
        const left = deletions[index];
        const right = additions[index];
        rows.push({
          ...(left ? { left } : {}),
          ...(right ? { right } : {}),
        });
      }
      deletions = [];
      additions = [];
    };
    for (const line of hunk.lines) {
      if (line.kind === 'del' && line.oldLine !== null) {
        deletions.push({ no: line.oldLine, text: line.text, kind: 'del' });
      } else if (line.kind === 'add' && line.newLine !== null) {
        additions.push({ no: line.newLine, text: line.text, kind: 'add' });
      } else {
        flush();
        rows.push({
          left: { no: line.oldLine ?? 0, text: line.text, kind: 'context' },
          right: { no: line.newLine ?? 0, text: line.text, kind: 'context' },
        });
      }
    }
    flush();
    return rows;
  }

  function hunkHeader(hunk: UnifiedDiffHunk): string {
    return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
  }
</script>

{#if file.binary}
  <p class="m-0 p-4 text-label text-muted-foreground">Binary file; changes cannot be shown</p>
{:else if file.oversized}
  <p class="m-0 p-4 text-label text-muted-foreground">File too large; changes cannot be shown</p>
{:else if !file.diff}
  <p class="m-0 p-4 text-label text-muted-foreground">
    {#if file.status === 'added'}
      Created in this task; no text preview is available.
    {:else if file.status === 'deleted'}
      Removed in this task.
    {:else if file.status === 'modified'}
      Modified in this task; no text preview is available.
    {:else}
      The diff for this file is unavailable on the runner.
    {/if}
  </p>
{:else}
  <div class="py-3">
    {#if note}
      <p class="m-0 px-4 pb-2 text-caption text-muted-foreground">{note}</p>
    {/if}
    {#if rendered.truncated}
      <p class="m-0 px-4 pb-2 text-caption text-muted-foreground">
        Showing the first {rendered.limit} lines
      </p>
    {/if}
    <div class={wrap ? '' : 'overflow-x-auto'}>
      {#each rendered.hunks as hunk, hunkIndex (hunkIndex)}
        <section class="mb-2">
          <div class="px-4 py-1 font-mono text-caption text-muted-foreground">
            {hunkHeader(hunk)}
          </div>
          {#if useSplit}
            {#each splitRows(hunk) as row, rowIndex (rowIndex)}
              <div class="grid grid-cols-2">
                <div
                  class={cn(
                    'flex min-h-5 min-w-0 font-mono text-caption leading-5',
                    row.left?.kind === 'del' && 'bg-destructive-muted text-destructive-muted-foreground',
                    row.left?.kind === 'context' && 'text-muted-foreground',
                  )}
                >
                  <span class="w-10 shrink-0 pr-2 text-right text-muted-foreground select-none">
                    {row.left?.no ?? ''}
                  </span>
                  <span
                    class={cn(
                      'min-w-0 flex-1 pr-3',
                      wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
                    )}>{row.left?.text ?? ''}</span
                  >
                </div>
                <div
                  class={cn(
                    'flex min-h-5 min-w-0 border-l border-border/70 font-mono text-caption leading-5',
                    row.right?.kind === 'add' && 'bg-success-muted text-success-muted-foreground',
                    row.right?.kind === 'context' && 'text-muted-foreground',
                  )}
                >
                  <span class="w-10 shrink-0 pr-2 text-right text-muted-foreground select-none">
                    {row.right?.no ?? ''}
                  </span>
                  <span
                    class={cn(
                      'min-w-0 flex-1 pr-3',
                      wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
                    )}>{row.right?.text ?? ''}</span
                  >
                </div>
              </div>
            {/each}
          {:else}
            {#each hunk.lines as line, lineIndex (lineIndex)}
              <div
                class={cn(
                  'flex min-h-5 font-mono text-caption leading-5',
                  line.kind === 'add' && 'bg-success-muted text-success-muted-foreground',
                  line.kind === 'del' && 'bg-destructive-muted text-destructive-muted-foreground',
                  line.kind === 'context' && 'text-foreground',
                )}
              >
                <span class="w-10 shrink-0 pr-2 text-right text-muted-foreground select-none">
                  {line.oldLine ?? ''}
                </span>
                <span class="w-10 shrink-0 pr-2 text-right text-muted-foreground select-none">
                  {line.newLine ?? ''}
                </span>
                <span class="w-4 shrink-0 text-center select-none" aria-hidden="true">
                  {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                </span>
                <span
                  class={cn(
                    'min-w-0 flex-1 pr-4',
                    wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
                  )}>{line.text}</span
                >
              </div>
            {/each}
          {/if}
        </section>
      {/each}
    </div>
  </div>
{/if}
