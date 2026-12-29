<script lang="ts">
  import * as Popover from '$lib/components/ui/popover';
  import type { TaskUsage } from './task-transcript';
  import TaskCopyButton from './TaskCopyButton.svelte';
  import {
    formatCacheHitPercent,
    formatExactTokens,
    formatMessageClock,
    formatUsageLabel,
  } from './task-view';

  let {
    text,
    usage,
    modelLabel = null,
    at = null,
  }: {
    text: string;
    usage: TaskUsage | null;
    modelLabel?: string | null;
    at?: number | null;
  } = $props();

  const cacheHit = $derived.by(() => {
    if (!usage || usage.cacheReadTokens === null) return null;
    const prompt =
      (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
    return formatCacheHitPercent(usage.cacheReadTokens, prompt);
  });
</script>

<div class="flex items-center gap-1 text-caption text-muted-foreground">
  {#if text}
    <TaskCopyButton text={text} label="Copy answer" />
  {/if}
  {#if usage}
    <Popover.Root>
      <Popover.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            class="inline-flex h-7 items-center rounded-full px-2 text-caption text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none data-[state=open]:bg-foreground/5 data-[state=open]:text-foreground"
            aria-label={`${formatUsageLabel(usage)} details`}
          >
            <span class="tabular-nums">{formatUsageLabel(usage)}</span>
          </button>
        {/snippet}
      </Popover.Trigger>
      <Popover.Content align="start" sideOffset={6} class="w-72 gap-0 p-4">
        <div class="flex items-center justify-between gap-3">
          <span class="text-label font-medium text-foreground">Turn usage</span>
          <span class="font-mono text-caption text-muted-foreground tabular-nums">
            {formatExactTokens(usage.totalTokens)} tok
          </span>
        </div>
        <div class="my-2.5 h-px bg-border"></div>
        <dl class="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-caption">
          {#if modelLabel}
            <dt class="text-muted-foreground">Model</dt>
            <dd class="m-0 truncate text-right text-foreground" title={modelLabel}>{modelLabel}</dd>
          {/if}
          {#if cacheHit !== null}
            <dt class="text-muted-foreground">Cache hit</dt>
            <dd class="m-0 text-right text-foreground tabular-nums">{cacheHit}%</dd>
          {/if}
          {#if usage.inputTokens !== null}
            <dt class="text-muted-foreground">Uncached input</dt>
            <dd class="m-0 text-right text-foreground tabular-nums">
              {formatExactTokens(usage.inputTokens)} tok
            </dd>
          {/if}
          {#if usage.cacheReadTokens !== null}
            <dt class="text-muted-foreground">Cached input</dt>
            <dd class="m-0 text-right text-foreground tabular-nums">
              {formatExactTokens(usage.cacheReadTokens)} tok
            </dd>
          {/if}
          {#if usage.cacheWriteTokens !== null}
            <dt class="text-muted-foreground">Cache write</dt>
            <dd class="m-0 text-right text-foreground tabular-nums">
              {formatExactTokens(usage.cacheWriteTokens)} tok
            </dd>
          {/if}
          {#if usage.outputTokens !== null}
            <dt class="text-muted-foreground">Output</dt>
            <dd class="m-0 text-right text-foreground tabular-nums">
              {formatExactTokens(usage.outputTokens)} tok
              {#if usage.reasoningTokens !== null}
                <span class="text-muted-foreground">
                  ({formatExactTokens(usage.reasoningTokens)} reasoning)
                </span>
              {/if}
            </dd>
          {/if}
        </dl>
      </Popover.Content>
    </Popover.Root>
  {/if}
  {#if at !== null}
    <span class="ml-1 text-caption text-muted-foreground">{formatMessageClock(at)}</span>
  {/if}
</div>
