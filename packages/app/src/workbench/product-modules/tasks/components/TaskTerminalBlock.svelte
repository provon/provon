<script lang="ts">
  import { cn } from '$lib/utils';
  import TaskCopyButton from './TaskCopyButton.svelte';
  import TaskProgressRing from './TaskProgressRing.svelte';
  import { parseAnsiLines, type ToolCard } from './task-tools';

  let { card }: { card: Extract<ToolCard, { kind: 'terminal' }> } = $props();

  const MAX_LINES = 16;
  let expanded = $state(false);

  const lines = $derived(parseAnsiLines(card.output ?? ''));
  const empty = $derived(
    lines.length === 0 || lines.every((line) => line.every((span) => span.text.trim() === '')),
  );
  const hidden = $derived(lines.length - MAX_LINES);
  const capped = $derived(hidden > 0 && !expanded);
  const headLines = $derived(Math.ceil(MAX_LINES / 2));
  const tailLines = $derived(MAX_LINES - headLines);
  const shownHead = $derived(capped ? lines.slice(0, headLines) : lines);
  const shownTail = $derived(capped ? lines.slice(lines.length - tailLines) : []);
  const commandLines = $derived(
    (card.command.endsWith('\n') ? card.command.slice(0, -1) : card.command).split('\n'),
  );
  const runState = $derived(
    card.running
      ? 'ongoing'
      : (card.exitCode !== undefined && card.exitCode !== 0) || card.signal !== undefined
        ? 'error'
        : 'done',
  );
  const statusLabel = $derived(
    card.running
      ? null
      : card.signal
        ? `signal ${card.signal}`
        : card.exitCode === undefined || card.exitCode === 0
          ? null
          : card.exitCode === null
            ? 'no exit code'
            : `exit code ${card.exitCode}`,
  );
  const promptLabel = $derived(promptFor(card.cwd));
  const stateLabel = $derived(runState === 'ongoing' ? 'Running' : runState === 'error' ? 'Failed' : 'Done');

  function promptFor(cwd: string | undefined): string {
    if (!cwd) return '$';
    const trimmed = cwd.replace(/[/\\]+$/, '');
    if (!trimmed) return '$';
    const segment = trimmed.split(/[/\\]/).pop();
    return segment && segment !== '.' ? segment : '$';
  }
</script>

<div class="flex flex-col overflow-hidden rounded-md border border-border-subtle bg-muted/10">
  <div class="flex items-start gap-2 border-b border-border-subtle bg-muted/40 px-3 py-2">
    <div class="flex min-w-0 flex-1 flex-col gap-0.5 font-mono text-caption leading-5">
      {#each commandLines as line, index (index)}
        <div class="flex min-w-0 items-start gap-2">
          {#if index === 0}
            <span class="mt-1 inline-flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
              {#if runState === 'ongoing'}
                <TaskProgressRing class="size-3 text-info" />
              {:else}
                <span
                  class={cn(
                    'size-1.5 rounded-full',
                    runState === 'error' ? 'bg-destructive' : 'bg-success',
                  )}
                ></span>
              {/if}
            </span>
          {:else}
            <span class="w-3 shrink-0"></span>
          {/if}
          <span class="shrink-0 text-muted-foreground">{index === 0 ? promptLabel : '$'}</span>
          <span class="min-w-0 whitespace-pre-wrap break-all text-foreground">{line}</span>
        </div>
      {/each}
    </div>
    <span class="sr-only">{stateLabel}</span>
    {#if statusLabel}
      <span
        class={cn(
          'shrink-0 rounded-md px-1.5 py-0.5 font-mono text-micro leading-4',
          runState === 'error'
            ? 'bg-destructive-muted text-destructive-muted-foreground'
            : 'bg-muted text-muted-foreground',
        )}
      >
        {statusLabel}
      </span>
    {/if}
    {#if !card.running && !empty && card.output}
      <TaskCopyButton text={card.output} label="Copy output" showText />
    {/if}
  </div>
  {#if card.running && empty}
    <div class="hidden"></div>
  {:else if empty}
    <div class="px-3 py-2 font-mono text-caption text-muted-foreground">No output</div>
  {:else}
    <div class="overflow-x-auto px-3 py-2 font-mono text-caption leading-5">
      {#each shownHead as line, index (index)}
        <div class="min-h-5 whitespace-pre">
          {#each line as span, spanIndex (spanIndex)}<span class={span.className ?? undefined}>{span.text}</span>{/each}
        </div>
      {/each}
      {#if hidden > 0}
        <button
          type="button"
          class="my-1 inline-flex rounded-sm px-1 text-caption text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          aria-expanded={expanded}
          onclick={() => (expanded = !expanded)}
        >
          {expanded ? 'Collapse' : `… ${hidden} more lines`}
        </button>
      {/if}
      {#each shownTail as line, index (index)}
        <div class="min-h-5 whitespace-pre">
          {#each line as span, spanIndex (spanIndex)}<span class={span.className ?? undefined}>{span.text}</span>{/each}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  :global(.ansi-fg-black) {
    color: var(--muted-foreground);
  }

  :global(.ansi-fg-red) {
    color: var(--destructive);
  }

  :global(.ansi-fg-green) {
    color: var(--success);
  }

  :global(.ansi-fg-yellow) {
    color: var(--warning);
  }

  :global(.ansi-fg-blue) {
    color: var(--info);
  }

  :global(.ansi-fg-magenta) {
    color: var(--syntax-function);
  }

  :global(.ansi-fg-cyan) {
    color: var(--syntax-property);
  }

  :global(.ansi-fg-white) {
    color: var(--foreground);
  }

  :global(.ansi-bg-black) {
    background: var(--muted);
  }

  :global(.ansi-bg-red) {
    background: var(--destructive-muted);
  }

  :global(.ansi-bg-green) {
    background: var(--success-muted);
  }

  :global(.ansi-bg-yellow) {
    background: var(--warning-muted);
  }

  :global(.ansi-bg-blue) {
    background: var(--info-muted);
  }

  :global(.ansi-bg-magenta) {
    background: var(--muted);
  }

  :global(.ansi-bg-cyan) {
    background: var(--info-muted);
  }

  :global(.ansi-bg-white) {
    background: var(--secondary);
  }

  :global(.ansi-bold) {
    font-weight: 600;
  }

  :global(.ansi-dim) {
    opacity: 0.65;
  }

  :global(.ansi-italic) {
    font-style: italic;
  }

  :global(.ansi-underline) {
    text-decoration: underline;
  }
</style>
