<script lang="ts">
  import { onDestroy } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import { ScrollArea } from '$lib/components/ui/scroll-area';
  import type { ConversationTrajectoryStep, ConversationTrajectoryTurn } from '@provon/observability/conversation/trajectory-read-model';
  import type {
    TrajectoryMessageOutline,
    TrajectoryStepContent,
    TrajectoryStepContentRef,
  } from '@provon/observability/conversation/trajectory-outline';
  import type { JsonValue } from '@provon/telemetry-schema';
  import TraceMessage from './TraceMessage.svelte';
  import { formatTokenCount, formatCostCompact } from './span-display';
  import { normalizeMessage, toolCallContextById, type ChatPart, type ToolCallContext } from './chat-message';
  import { prettyJson, formatBytes } from '$lib/utils/format';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import Clock from '@lucide/svelte/icons/clock';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import AlertCircle from '@lucide/svelte/icons/alert-circle';
  import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Loader2 from '@lucide/svelte/icons/loader-2';
  import { toast } from 'svelte-sonner';

  let {
    turns = [],
    selectedSpanId = null,
    selectedSpanTraceId = null,
    loading = false,
    error = null,
    hasPrev = false,
    hasNext = false,
    loadingPrev = false,
    loadingNext = false,
    prevError = null,
    nextError = null,
    onSelectSpan,
    onLoadPrev,
    onLoadNext,
    onViewportReady = null,
    collapsedStepKeys = new Set<string>(),
    onToggleStep = null,
    searchQuery = '',
    showMetrics = true,
    resolveStepContent,
    isStepContentLoading,
    onEnsureStepContent,
    contentError = null,
    onRetryContent = null,
  } = $props<{
    turns?: ConversationTrajectoryTurn[];
    selectedSpanId: string | null;
    selectedSpanTraceId: string | null;
    loading: boolean;
    error: string | null;
    hasPrev: boolean;
    hasNext: boolean;
    loadingPrev: boolean;
    loadingNext: boolean;
    prevError?: string | null;
    nextError?: string | null;
    onSelectSpan: (traceId: string, spanId: string) => void;
    onLoadPrev: () => void;
    onLoadNext: () => void;
    onViewportReady?: ((el: HTMLElement | null) => void) | null;
    collapsedStepKeys?: ReadonlySet<string>;
    onToggleStep?: ((traceId: string, spanId: string) => void) | null;
    searchQuery: string;
    showMetrics: boolean;
    resolveStepContent: (traceId: string, spanId: string) => TrajectoryStepContent | null;
    isStepContentLoading: (traceId: string, spanId: string) => boolean;
    onEnsureStepContent: (ref: TrajectoryStepContentRef) => void;
    contentError?: string | null;
    onRetryContent?: (() => void) | null;
  }>();

  type StatusKind = 'ok' | 'attention' | 'error' | 'unknown';
  type MessageDirection = 'input' | 'output';

  interface StepDividerRow {
    kind: 'step-divider';
    traceId: string;
    spanId: string;
    turnNumber: number;
    stepNumber: number;
    step: ConversationTrajectoryStep;
  }

  interface MessageRow {
    kind: 'message';
    traceId: string;
    spanId: string;
    message: JsonValue;
    role: string;
    direction: MessageDirection;
    isUser: boolean;
    isToolRole: boolean;
    toolCallId: string | null;
    toolCallContext: ToolCallContext | null;
    toolResult: string | null;
  }

  interface MessageOutlineRow {
    kind: 'message-outline';
    traceId: string;
    spanId: string;
    outline: TrajectoryMessageOutline;
    direction: MessageDirection;
    isUser: boolean;
    isToolRole: boolean;
    toolName: string | null;
  }

  interface ToolEventRow {
    kind: 'tool-event';
    traceId: string;
    spanId: string;
    toolName: string;
    status: string;
    latencyMs: number | null;
    isError: boolean;
  }

  type TrajectoryRow = StepDividerRow | MessageRow | MessageOutlineRow | ToolEventRow;

  function stepKey(traceId: string, spanId: string): string {
    return `${traceId}:${spanId}`;
  }

  function isStepCollapsed(traceId: string, spanId: string): boolean {
    return collapsedStepKeys.has(stepKey(traceId, spanId));
  }

  function toggleStep(row: StepDividerRow): void {
    onSelectSpan(row.traceId, row.spanId);
    onToggleStep?.(row.traceId, row.spanId);
  }

  function partsToSearchText(parts: readonly ChatPart[]): string {
    return parts
      .map((part) => {
        if (part.kind === 'text' || part.kind === 'reasoning') return part.content;
        if (part.kind === 'tool_call') return `${part.name ?? ''} ${part.id ?? ''} ${prettyJson(part.args)}`;
        if (part.kind === 'tool_call_response') return `${part.id ?? ''} ${prettyJson(part.result)}`;
        return '';
      })
      .join('\n');
  }

  let viewportRef: HTMLElement | null = $state(null);
  let copiedMessageKey = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  // --- Viewport-gated lazy content hydration --------------------------------
  // One shared observer rooted on the scroll viewport. Each step divider
  // attaches `lazyStepContent`; it is hydrated only while expanded and within
  // the prefetch margin, so "expand all" never fetches off-screen bodies.
  const CONTENT_PREFETCH_MARGIN_PX = 450;
  interface LazyStepContentParams {
    ref: TrajectoryStepContentRef;
    collapsed: boolean;
  }

  let lazyContentObserver: IntersectionObserver | null = null;
  const lazyParamsByElement = new Map<HTMLElement, LazyStepContentParams>();

  function lazyStepContent(el: HTMLElement, params: LazyStepContentParams) {
    lazyParamsByElement.set(el, params);
    if (!params.collapsed && lazyContentObserver) lazyContentObserver.observe(el);
    return {
      update(next: LazyStepContentParams) {
        const previous = lazyParamsByElement.get(el);
        lazyParamsByElement.set(el, next);
        if (next.collapsed) {
          lazyContentObserver?.unobserve(el);
        } else if (previous?.collapsed || !lazyContentObserver) {
          // Just expanded, or the observer was not ready at mount: arm it and
          // let the observer fire immediately if already in view.
          lazyContentObserver?.observe(el);
        }
      },
      destroy() {
        lazyContentObserver?.unobserve(el);
        lazyParamsByElement.delete(el);
      },
    };
  }

  function messageKey(row: MessageRow, rowIndex: number): string {
    return `${row.traceId}:${row.spanId}:${row.direction}:${rowIndex}`;
  }

  async function copyMessage(key: string, message: JsonValue): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Select the message and copy it manually.');
      return;
    }

    try {
      await navigator.clipboard.writeText(prettyJson(message));
      copiedMessageKey = key;
      if (copiedTimer !== null) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copiedMessageKey = null;
        copiedTimer = null;
      }, 1500);
    } catch {
      toast.error('Clipboard permission was denied. Select the message and copy it manually.');
    }
  }

  onDestroy(() => {
    if (copiedTimer !== null) clearTimeout(copiedTimer);
  });

  function toolEventsFromStep(step: ConversationTrajectoryStep): ToolEventRow[] {
    return step.operations
      .filter((span) => span.tool_name)
      .map((span) => ({
        kind: 'tool-event' as const,
        traceId: step.model_call.trace_id,
        spanId: span.span_id,
        toolName: span.tool_name ?? 'unknown',
        status: span.status,
        latencyMs: span.latency_ms,
        isError: span.status.toLowerCase() === 'error',
      }));
  }

  function messageRows(
    step: ConversationTrajectoryStep,
    messages: readonly JsonValue[],
    direction: MessageDirection,
    toolCallsById: ReadonlyMap<string, ToolCallContext>,
  ): MessageRow[] {
    return messages.map((message) => {
      const normalized = normalizeMessage(message);
      const role = normalized.role.toLowerCase();
      const toolResponse = normalized.parts.find((part) => part.kind === 'tool_call_response');
      const toolCallId = toolResponse?.kind === 'tool_call_response' ? (toolResponse.id ?? null) : null;
      return {
        kind: 'message' as const,
        traceId: step.model_call.trace_id,
        spanId: step.model_call.span_id,
        message,
        role,
        direction,
        isUser: role === 'user',
        isToolRole: role === 'tool' || role === 'function',
        toolCallId,
        toolCallContext: toolCallId ? (toolCallsById.get(toolCallId) ?? null) : null,
        toolResult:
          toolResponse?.kind === 'tool_call_response' ? prettyJson(toolResponse.result) : null,
      };
    });
  }

  function outlineRows(
    step: ConversationTrajectoryStep,
    outlines: readonly TrajectoryMessageOutline[],
    direction: MessageDirection,
  ): MessageOutlineRow[] {
    return outlines.map((outline) => {
      const role = outline.role.toLowerCase();
      const toolName = outline.toolCalls[0]?.name ?? null;
      return {
        kind: 'message-outline' as const,
        traceId: step.model_call.trace_id,
        spanId: step.model_call.span_id,
        outline,
        direction,
        isUser: role === 'user',
        isToolRole: role === 'tool' || role === 'function',
        toolName,
      };
    });
  }

  const allRows = $derived.by<TrajectoryRow[]>(() => {
    const rows: TrajectoryRow[] = [];
    for (const turn of turns) {
      for (const step of turn.steps) {
        const traceId = step.model_call.trace_id;
        const spanId = step.model_call.span_id;
        rows.push({
          kind: 'step-divider',
          traceId,
          spanId,
          turnNumber: turn.turn_number,
          stepNumber: step.step_number,
          step,
        });
        const content = resolveStepContent(traceId, spanId);
        if (content) {
          const toolCallsById = toolCallContextById([
            ...content.input_messages,
            ...content.output_messages,
          ]);
          rows.push(...messageRows(step, content.input_messages, 'input', toolCallsById));
          rows.push(...messageRows(step, content.output_messages, 'output', toolCallsById));
        } else {
          rows.push(...outlineRows(step, step.input_messages, 'input'));
          rows.push(...outlineRows(step, step.output_messages, 'output'));
        }
        rows.push(...toolEventsFromStep(step));
      }
    }
    return rows;
  });

  // Full step content is viewport-gated: see `lazyStepContent` and its
  // IntersectionObserver below. Expanding steps only changes layout; a step's
  // content is fetched when it is expanded AND in (or one screen of) view.

  const filteredRows = $derived.by<TrajectoryRow[]>(() => {
    const query = searchQuery.trim().toLowerCase();
    const result: TrajectoryRow[] = [];
    let hideCollapsedStepChildren = false;
    for (const row of allRows) {
      if (!query) {
        if (row.kind === 'step-divider') {
          hideCollapsedStepChildren = isStepCollapsed(row.traceId, row.spanId);
          result.push(row);
        } else if (!hideCollapsedStepChildren) {
          result.push(row);
        }
        continue;
      }
      if (row.kind === 'step-divider') {
        const title = `step ${row.stepNumber} turn ${row.turnNumber} ${row.step.model_call.span_id} ${row.step.model_call.operation_name ?? ''} ${row.step.model_call.model_id ?? ''}`.toLowerCase();
        if (title.includes(query)) result.push(row);
      } else if (row.kind === 'message') {
        const normalized = normalizeMessage(row.message);
        const text = partsToSearchText(normalized.parts).toLowerCase();
        if (
          text.includes(query) ||
          normalized.role.toLowerCase().includes(query) ||
          row.direction.includes(query)
        ) {
          result.push(row);
        }
      } else if (row.kind === 'message-outline') {
        const text = `${row.outline.preview ?? ''} ${row.outline.role} ${row.toolName ?? ''} ${row.direction}`.toLowerCase();
        if (text.includes(query)) result.push(row);
      } else if (row.toolName.toLowerCase().includes(query)) {
        result.push(row);
      }
    }
    return result;
  });

  function isRowSelected(row: TrajectoryRow): boolean {
    return selectedSpanTraceId === row.traceId && selectedSpanId === row.spanId;
  }

  function handleRowClick(row: TrajectoryRow): void {
    onSelectSpan(row.traceId, row.spanId);
  }

  function roleLabel(role: string): string {
    if (role === 'model') return 'Assistant';
    if (!role) return 'Unknown';
    return `${role.slice(0, 1).toUpperCase()}${role.slice(1)}`;
  }

  function statusDotClass(status: StatusKind): string {
    switch (status) {
      case 'ok':
        return 'bg-success';
      case 'attention':
        return 'bg-warning';
      case 'error':
        return 'bg-destructive';
      default:
        return 'bg-muted-foreground';
    }
  }

  function formatLatency(ms: number | null): string {
    if (ms === null) return '';
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(0)}ms`;
  }

  $effect(() => {
    onViewportReady?.(viewportRef);
  });

  // (Re)create the lazy-hydration observer whenever the scroll viewport is
  // ready. Effects do not run during SSR, where IntersectionObserver is absent.
  $effect(() => {
    const root = viewportRef;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          const params = lazyParamsByElement.get(el);
          if (!params || params.collapsed) continue;
          onEnsureStepContent(params.ref);
          // Content stays cached for the session; no need to keep watching it.
          observer.unobserve(el);
        }
      },
      { root, rootMargin: `${CONTENT_PREFETCH_MARGIN_PX}px 0px`, threshold: 0 },
    );
    lazyContentObserver = observer;
    for (const [el, params] of lazyParamsByElement) {
      if (!params.collapsed) observer.observe(el);
    }
    return () => {
      observer.disconnect();
      if (lazyContentObserver === observer) lazyContentObserver = null;
    };
  });
</script>

<div class="flex h-full min-h-0 flex-col overflow-hidden">
  <ScrollArea bind:viewportRef={viewportRef} class="min-h-0 flex-1 overflow-hidden">
    <div class="px-3 py-2">
      {#if loading && turns.length === 0}
        <div class="p-4 text-center text-label text-muted-foreground">Loading trajectory…</div>
      {:else if error}
        <div class="p-4 text-center text-label text-destructive bg-destructive/10 rounded-lg">{error}</div>
      {:else if filteredRows.length === 0}
        <div class="p-4 text-center text-label text-muted-foreground">
          {searchQuery ? 'No matching messages' : 'No trajectory data'}
        </div>
      {:else}
        <!-- Load earlier (top) -->
        {#if hasPrev || prevError}
          <div class="flex justify-center py-1">
            {#if prevError}
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-caption text-destructive hover:bg-destructive/10"
                onclick={onLoadPrev}
                title="Retry loading earlier turns"
              >
                <AlertCircle class="size-3" />
                Retry earlier
              </button>
            {:else}
              <Button
                variant="ghost"
                size="sm"
                class="h-7 gap-1 text-caption"
                disabled={loadingPrev}
                onclick={onLoadPrev}
              >
                <ArrowUp class="size-3" />
                {loadingPrev ? 'Loading…' : 'Load earlier'}
              </Button>
            {/if}
          </div>
        {/if}

        <div class="space-y-1.5">
          {#if contentError}
            <div class="flex items-center gap-1.5 rounded-md bg-destructive/10 px-2 py-1 text-caption text-destructive">
              <AlertCircle class="size-3 shrink-0" />
              <span class="min-w-0 truncate">Some message content could not be loaded: {contentError}</span>
              {#if onRetryContent}
                <button
                  type="button"
                  class="ml-auto inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium hover:bg-destructive/10"
                  onclick={onRetryContent}
                >
                  Retry
                </button>
              {/if}
            </div>
          {/if}
          {#each filteredRows as row, rowIndex (`${row.kind}-${row.traceId}-${row.spanId}-${rowIndex}`)}
            {#if row.kind === 'step-divider'}
              {@const step = row.step}
              {@const status = step.model_call.status as StatusKind}
              <button
                type="button"
                class="trajectory-step mt-2 flex w-full min-w-0 items-center gap-1.5 rounded-md border px-1.5 py-1 text-left transition-colors first:mt-0 {isRowSelected(row) ? 'border-primary/25 bg-primary/10 text-primary hover:bg-primary/15' : 'border-border/50 bg-muted/20 text-foreground hover:border-border hover:bg-muted/45'}"
                data-trajectory-selected={isRowSelected(row)}
                onclick={() => toggleStep(row)}
                aria-label={isStepCollapsed(row.traceId, row.spanId) ? `Expand Step ${row.stepNumber}` : `Collapse Step ${row.stepNumber}`}
                aria-expanded={!isStepCollapsed(row.traceId, row.spanId)}
                use:lazyStepContent={{
                  ref: row.step.content_ref,
                  collapsed: isStepCollapsed(row.traceId, row.spanId),
                }}
              >
                <span class={`size-1.5 shrink-0 rounded-full ${statusDotClass(status)}`}></span>
                <span class="shrink-0 text-caption font-semibold">Step {row.stepNumber}</span>
                <span class="shrink-0 text-micro text-muted-foreground">Turn {row.turnNumber}</span>
                <span class="min-w-0 flex-1"></span>
                {#if showMetrics}
                  <span class="flex shrink-0 items-center gap-1.5 text-micro text-muted-foreground">
                    {#if step.model_call.latency_ms !== null}
                      <span class="flex items-center gap-0.5">
                        <Clock class="size-2.5" />
                        {formatLatency(step.model_call.latency_ms)}
                      </span>
                    {/if}
                    {#if step.model_call.total_tokens > 0}
                      <span class="font-mono">{formatTokenCount(step.model_call.total_tokens)}</span>
                    {/if}
                    {#if step.model_call.total_cost_usd > 0}
                      <span class="font-mono">{formatCostCompact(step.model_call.total_cost_usd)}</span>
                    {/if}
                  </span>
                {/if}
                <span
                  class="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
                  aria-hidden="true"
                >
                  {#if isStepCollapsed(row.traceId, row.spanId)}
                    <ChevronRight class="size-3.5" />
                  {:else}
                    <ChevronDown class="size-3.5" />
                  {/if}
                </span>
              </button>

            {:else if row.kind === 'message'}
              {@const copyKey = messageKey(row, rowIndex)}
              {@const copyLabel = `Copy ${roleLabel(row.role)} message`}
              <div
                class="trajectory-message-row relative flex w-full"
                data-trajectory-selected={isRowSelected(row)}
              >
                {#if row.isToolRole}
                  <button
                    type="button"
                    class="trajectory-card trajectory-tool-result group w-full cursor-pointer px-3 py-2.5 text-left {isRowSelected(row) ? 'trajectory-card-selected' : ''}"
                    onclick={() => handleRowClick(row)}
                  >
                    <div class="trajectory-card-header">
                      <span class="trajectory-card-role">Tool</span>
                      <span class="trajectory-card-name">
                        {row.toolCallContext?.name ?? 'Tool result'}
                      </span>
                      {#if row.toolCallId}
                        <span class="trajectory-card-meta" title={row.toolCallId}>
                          {row.toolCallId}
                        </span>
                      {/if}
                    </div>
                    {#if row.toolCallContext}
                      <div class="trajectory-tool-section">
                        <div class="trajectory-card-kicker">Arguments</div>
                        <pre class="trajectory-code-block">{prettyJson(row.toolCallContext.args)}</pre>
                      </div>
                      <div class="trajectory-card-kicker">Result</div>
                    {/if}
                    <div class="trajectory-tool-result-content">
                      <pre class="m-0 whitespace-pre-wrap break-words text-caption leading-relaxed text-foreground">{row.toolResult ?? prettyJson(row.message)}</pre>
                    </div>
                  </button>
                {:else}
                  <button
                    type="button"
                    class="trajectory-card trajectory-msg group w-full cursor-pointer px-3 py-2.5 text-left {isRowSelected(row) ? 'trajectory-card-selected' : ''}"
                    onclick={() => handleRowClick(row)}
                  >
                    <div class="trajectory-card-header">
                      <span class="trajectory-card-role">{roleLabel(row.role)}</span>
                      <span class="trajectory-card-meta">{row.direction}</span>
                    </div>
                    <TraceMessage message={row.message} showIdentity={false} compact />
                  </button>
                {/if}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="trajectory-card-copy absolute right-1.5 top-1.5 z-10 text-muted-foreground hover:bg-background/80 hover:text-foreground {copiedMessageKey === copyKey ? 'trajectory-card-copy-visible text-success' : ''}"
                  title={copiedMessageKey === copyKey ? 'Copied' : copyLabel}
                  aria-label={copiedMessageKey === copyKey ? `${roleLabel(row.role)} message copied` : copyLabel}
                  onclick={() => copyMessage(copyKey, row.message)}
                >
                  {#if copiedMessageKey === copyKey}
                    <Check class="size-3 text-success" />
                  {:else}
                    <Copy class="size-3" />
                  {/if}
                </Button>
              </div>

            {:else if row.kind === 'message-outline'}
              {@const outline = row.outline}
              {@const loadingContent = isStepContentLoading(row.traceId, row.spanId)}
              <div class="trajectory-message-row relative flex w-full" data-trajectory-selected={isRowSelected(row)}>
                <button
                  type="button"
                  class="trajectory-card group w-full cursor-pointer px-3 py-2.5 text-left {isRowSelected(row) ? 'trajectory-card-selected' : ''}"
                  onclick={() => handleRowClick(row)}
                >
                  <div class="trajectory-card-header">
                    <span class="trajectory-card-role">{row.isToolRole ? 'Tool' : roleLabel(outline.role)}</span>
                    {#if row.isToolRole && row.toolName}
                      <span class="trajectory-card-name">{row.toolName}</span>
                    {/if}
                    <span class="trajectory-card-meta">{row.direction} · {formatBytes(outline.byteSize)}</span>
                    {#if loadingContent}
                      <span
                        class="trajectory-card-meta inline-flex items-center"
                        title="Loading full message content"
                        aria-label="Loading full message content"
                      >
                        <Loader2 class="size-2.5 animate-spin" />
                      </span>
                    {/if}
                  </div>
                  <p class="m-0 line-clamp-3 whitespace-pre-wrap break-words text-caption leading-relaxed text-muted-foreground">
                    {outline.preview ?? (outline.toolCalls.length > 0
                      ? outline.toolCalls.map((call) => call.name ?? 'Tool call').join(', ')
                      : 'Structured content')}
                  </p>
                </button>
              </div>

            {:else if row.kind === 'tool-event'}
              <div class="flex w-full" data-trajectory-selected={isRowSelected(row)}>
                <button
                  type="button"
                  class="trajectory-card trajectory-tool-event group flex w-full items-center gap-2 px-3 py-2 text-left {isRowSelected(row) ? 'trajectory-card-selected' : ''}"
                  onclick={() => handleRowClick(row)}
                >
                  <span class="trajectory-card-role">Tool</span>
                  <span class="min-w-0 truncate text-caption font-mono text-foreground">{row.toolName}</span>
                  <span class="ml-auto flex shrink-0 items-center gap-1.5">
                    {#if row.isError}
                      <span class="inline-flex items-center gap-1 text-micro text-destructive">
                        <AlertCircle class="size-3" />
                        Error
                      </span>
                    {:else}
                      <span class="inline-flex items-center gap-1 text-micro text-success-muted-foreground">
                        <CheckCircle2 class="size-3" />
                        Done
                      </span>
                    {/if}
                    {#if showMetrics && row.latencyMs !== null}
                      <span class="text-micro text-muted-foreground">{formatLatency(row.latencyMs)}</span>
                    {/if}
                  </span>
                </button>
              </div>
            {/if}
          {/each}
        </div>

        <!-- Load later (bottom) -->
        {#if hasNext || nextError}
          <div class="flex justify-center py-1">
            {#if nextError}
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-caption text-destructive hover:bg-destructive/10"
                onclick={onLoadNext}
                title="Retry loading later turns"
              >
                <AlertCircle class="size-3" />
                Retry later
              </button>
            {:else}
              <Button
                variant="ghost"
                size="sm"
                class="h-7 gap-1 text-caption"
                disabled={loadingNext}
                onclick={onLoadNext}
              >
                {loadingNext ? 'Loading…' : 'Load later'}
                <ArrowDown class="size-3" />
              </Button>
            {/if}
          </div>
        {/if}
      {/if}
    </div>
  </ScrollArea>
</div>

<style>
  .trajectory-card {
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    background: color-mix(in oklab, var(--muted) 24%, transparent);
    transition:
      background-color 140ms ease,
      border-color 140ms ease,
      box-shadow 140ms ease;
  }

  .trajectory-card:hover {
    border-color: color-mix(in oklab, var(--border) 72%, transparent);
    background: color-mix(in oklab, var(--muted) 46%, transparent);
  }

  .trajectory-card:focus-visible {
    border-color: color-mix(in oklab, var(--ring) 72%, transparent);
    box-shadow: 0 0 0 2px color-mix(in oklab, var(--ring) 18%, transparent);
    outline: none;
  }

  .trajectory-card-selected {
    border-color: color-mix(in oklab, var(--primary) 28%, transparent);
    background: color-mix(in oklab, var(--primary) 8%, var(--background));
  }

  .trajectory-card-selected:hover {
    border-color: color-mix(in oklab, var(--primary) 36%, transparent);
    background: color-mix(in oklab, var(--primary) 11%, var(--background));
  }

  :global(.trajectory-card-copy) {
    pointer-events: none;
    opacity: 0;
    transition:
      color 140ms ease,
      background-color 140ms ease,
      opacity 140ms ease;
  }

  .trajectory-message-row:hover :global(.trajectory-card-copy),
  .trajectory-message-row:focus-within :global(.trajectory-card-copy),
  :global(.trajectory-card-copy-visible) {
    pointer-events: auto;
    opacity: 1;
  }

  @media (hover: none), (pointer: coarse) {
    :global(.trajectory-card-copy) {
      pointer-events: auto;
      opacity: 1;
    }
  }

  .trajectory-card-header {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 0.375rem;
    margin-bottom: 0.375rem;
    padding-right: 1.75rem;
    line-height: 1;
  }

  .trajectory-card-role {
    flex: none;
    color: var(--foreground);
    font-size: 0.6875rem;
    font-weight: 650;
  }

  .trajectory-card-name {
    min-width: 0;
    overflow: hidden;
    color: var(--foreground);
    font-family: var(--font-mono);
    font-size: 0.6875rem;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .trajectory-card-meta {
    min-width: 0;
    overflow: hidden;
    color: var(--muted-foreground);
    font-family: var(--font-mono);
    font-size: 0.625rem;
    font-weight: 400;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .trajectory-card-kicker {
    margin-bottom: 0.25rem;
    color: var(--muted-foreground);
    font-size: 0.625rem;
    font-weight: 600;
  }

  .trajectory-tool-section {
    margin-bottom: 0.5rem;
  }

  .trajectory-code-block {
    max-height: 8rem;
    margin: 0;
    overflow: auto;
    border: 0;
    border-radius: var(--radius-sm);
    background: color-mix(in oklab, var(--background) 74%, transparent);
    padding: 0.5rem;
    color: var(--muted-foreground);
    font-size: 0.6875rem;
    line-height: 1.35;
  }

  .trajectory-msg {
    display: flex;
    flex-direction: column;
  }

  .trajectory-msg > .trajectory-card-header {
    flex: none;
  }

  .trajectory-msg :global([data-trace-message]) {
    min-width: 0;
  }

  .trajectory-msg :global([data-trace-message] > .flex-1.min-w-0) {
    min-width: 0;
  }

  .trajectory-msg :global([data-trace-message-content]) {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .trajectory-msg :global(pre) {
    max-width: 100%;
  }

  .trajectory-tool-result-content {
    max-height: 240px;
    overflow-y: auto;
    overflow-x: hidden;
    border-radius: var(--radius-sm);
    background: color-mix(in oklab, var(--background) 74%, transparent);
    padding: 0.5rem;
    scrollbar-width: thin;
  }

  .trajectory-tool-result-content :global(pre),
  .trajectory-tool-result-content :global(p) {
    max-width: 100%;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
</style>
