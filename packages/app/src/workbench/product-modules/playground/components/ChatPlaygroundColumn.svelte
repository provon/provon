<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import ModelSelect from '$lib/components/ui/model-select/ModelSelect.svelte';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import { cn } from '$lib/utils';
  import type { RunMetrics } from '../client/run-metrics';
  import type { ChatColumn } from '../client/chat-playground-state.svelte';
  import Square from '@lucide/svelte/icons/square';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Play from '@lucide/svelte/icons/play';
  import ComparisonMetricsStrip from './ComparisonMetricsStrip.svelte';
  import RunErrorBanner from './RunErrorBanner.svelte';
  import ComparisonTranscript from './ComparisonTranscript.svelte';

  interface Props {
    column: ChatColumn;
    modelOptions: GatewayModelOption[];
    isRunning: boolean;
    streamedOutput: string;
    error?: string | null;
    metrics?: RunMetrics | null;
    fastestDurationMs?: number | null;
    onModelChange: (model: string) => void;
    onExecute: () => void;
    onStop: () => void;
    onRemove: () => void;
    onRegenerate: () => void;
    onDismissError?: () => void;
    onUpdateMessages: (messages: ChatColumn['request']['messages']) => void;
  }

  let {
    column,
    modelOptions,
    isRunning,
    streamedOutput,
    error = null,
    metrics = null,
    fastestDurationMs = null,
    onModelChange,
    onExecute,
    onStop,
    onRemove,
    onRegenerate,
    onDismissError,
    onUpdateMessages,
  }: Props = $props();

  const hasMessages = $derived(
    column.request.messages.some((message) => message.role !== 'system'),
  );
</script>

<div
  class={cn(
    'flex h-full min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card transition-colors',
    isRunning && 'border-primary/30 ring-1 ring-primary/10',
  )}
>
  <!-- Column header: model selector + run/stop + remove.
       Solid background (no backdrop-filter): a blurred sticky child escapes the
       rounded card's overflow clipping in Chromium and paints a square frosted
       block over the top corner, which reads as a chipped/missing corner. -->
  <div
    class="sticky top-0 z-10 flex min-h-10 items-center gap-2 rounded-t-[11px] bg-card px-3 py-2"
  >
    <span
      class={cn(
        'size-1.5 shrink-0 rounded-full ring-2 ring-background',
        isRunning
          ? 'animate-pulse bg-warning'
          : error
            ? 'bg-destructive'
            : column.lastResult
              ? 'bg-success'
              : 'bg-muted-foreground/40',
      )}
      aria-hidden="true"
    ></span>

    <ModelSelect
      value={column.model}
      options={modelOptions}
      variant="ghost"
      onValueChange={onModelChange}
    />

    <div class="ml-auto flex shrink-0 items-center gap-0.5">
      {#if isRunning}
        <Button
          variant="ghost"
          size="icon"
          class="size-7 rounded-md text-warning-muted-foreground"
          aria-label="Stop generation"
          title="Stop"
          onclick={onStop}
        >
          <Square class="size-3.5" strokeWidth={1.8} />
        </Button>
      {:else}
        <Button
          variant="ghost"
          size="icon"
          class="size-7 rounded-md text-muted-foreground hover:bg-primary/10 hover:text-primary"
          aria-label="Run this model"
          title="Run"
          disabled={!hasMessages}
          onclick={onExecute}
        >
          <Play class="size-3.5" strokeWidth={1.8} />
        </Button>
      {/if}

      <Button
        variant="ghost"
        size="icon"
        class="size-7 rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        aria-label="Remove model"
        title="Remove"
        onclick={onRemove}
      >
        <Trash2 class="size-3.5" strokeWidth={1.8} />
      </Button>
    </div>
  </div>

  <ComparisonMetricsStrip
    metrics={metrics}
    persistedDurationMs={column.lastResult?.duration_ms ?? null}
    {fastestDurationMs}
  />

  <RunErrorBanner error={error} onRetry={onExecute} onDismiss={() => onDismissError?.()} />

  <ComparisonTranscript
    messages={column.request.messages}
    {streamedOutput}
    isRunning={isRunning}
    innerClass="flex min-h-full flex-col gap-4"
    userMessageClass="whitespace-pre-wrap rounded-lg rounded-br-sm border border-border/70 bg-muted/60 px-3 py-2 text-body leading-relaxed"
    {onUpdateMessages}
    onRegenerate={() => onRegenerate()}
  >
    {#snippet emptyState()}
      <div class="flex flex-1 items-center justify-center py-8 text-center">
        <div class="max-w-52 space-y-1">
          <p class="text-label font-medium text-foreground">Ready to compare</p>
          <p class="text-caption leading-relaxed text-muted-foreground">
            Enter a shared message below to generate this model’s response.
          </p>
        </div>
      </div>
    {/snippet}
  </ComparisonTranscript>
</div>
