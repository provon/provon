<script lang="ts">
  import { onDestroy } from 'svelte';
  import { mergeProps } from 'bits-ui';
  import * as HoverCard from '$lib/components/ui/hover-card';
  import { ScrollArea } from '$lib/components/ui/scroll-area';
  import type { OTelSpan } from '@provon/telemetry-schema';
  import type { GatewayProviderCatalog } from '$lib/gateway/provider-catalog';
  import { formatMoney } from '$lib/utils/format';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Layers from '@lucide/svelte/icons/layers';
  import SpanHoverSummary from './SpanHoverSummary.svelte';
  import { formatTokenCount, spanDuration, spanUsageInfo } from './span-display';
  import {
    buildSelectedTreeEdges,
    computeVirtualWindow,
    getSpanVisualInfo,
    isEditableKeyboardTarget,
    spanKey,
    traceOrderById,
    treeColumnCenterRem,
    treeGuideVerticals,
    TREE_DOT_RADIUS_REM,
    TREE_INDENT_REM,
    TREE_ROW_HEIGHT,
    TREE_START_REM,
    type FlatSpanNode,
    type SpanTreeIndex,
  } from './span-tree-model';

  let {
    spans,
    treeIndex,
    flatTree,
    selectedTreeKey,
    expandedKeys,
    showMetrics = true,
    loading = false,
    error = null,
    providerCatalog,
    onSelectSpan,
    onToggleExpand,
  }: {
    spans: OTelSpan[];
    treeIndex: SpanTreeIndex;
    flatTree: FlatSpanNode[];
    selectedTreeKey: string | null;
    expandedKeys: ReadonlySet<string>;
    showMetrics?: boolean;
    loading?: boolean;
    error?: string | null;
    providerCatalog: GatewayProviderCatalog;
    onSelectSpan?: ((spanId: string, traceId?: string) => void) | null;
    onToggleExpand?: (treeKey: string, event: Event) => void;
  } = $props();

  const SPAN_HOVER_OPEN_DELAY_MS = 180;

  let treeViewportRef: HTMLElement | null = $state(null);
  let treeScrollTop = $state(0);
  let treeViewportHeight = $state(600);
  let activeSpanHoverId: string | null = $state(null);
  let intendedSpanHoverId: string | null = null;
  let spanHoverOpenTimer: ReturnType<typeof setTimeout> | null = null;

  const virtualTree = $derived(
    computeVirtualWindow(flatTree, treeScrollTop, treeViewportHeight),
  );
  const selectedTreeEdges = $derived(buildSelectedTreeEdges(flatTree, selectedTreeKey));
  const treeSpanCountLabel = $derived(
    `${spans.length} ${spans.length === 1 ? 'span' : 'spans'}`,
  );
  const traceOrder = $derived(traceOrderById(spans));
  const multiTrace = $derived(traceOrder.size > 1);

  $effect(() => {
    const viewport = treeViewportRef;
    if (!viewport) return;

    const syncTreeViewport = () => {
      treeScrollTop = viewport.scrollTop;
      treeViewportHeight = viewport.clientHeight;
    };

    syncTreeViewport();
    viewport.addEventListener('scroll', syncTreeViewport, { passive: true });
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncTreeViewport);
    resizeObserver?.observe(viewport);

    return () => {
      viewport.removeEventListener('scroll', syncTreeViewport);
      resizeObserver?.disconnect();
    };
  });

  // A new search result / expansion changes the visible rows: start at the top.
  $effect(() => {
    flatTree;
    if (treeViewportRef) treeViewportRef.scrollTop = 0;
    treeScrollTop = 0;
  });

  function setSpanHoverOpen(treeKey: string, open: boolean): void {
    if (!open && activeSpanHoverId === treeKey) activeSpanHoverId = null;
  }

  function scheduleSpanHover(treeKey: string): void {
    intendedSpanHoverId = treeKey;
    clearSpanHoverOpenTimer();
    if (activeSpanHoverId === treeKey) return;
    spanHoverOpenTimer = setTimeout(() => {
      spanHoverOpenTimer = null;
      if (intendedSpanHoverId === treeKey) activeSpanHoverId = treeKey;
    }, SPAN_HOVER_OPEN_DELAY_MS);
  }

  function clearSpanHoverIntent(treeKey: string): void {
    if (intendedSpanHoverId !== treeKey) return;
    intendedSpanHoverId = null;
    clearSpanHoverOpenTimer();
  }

  function clearSpanHoverOpenTimer(): void {
    if (spanHoverOpenTimer === null) return;
    clearTimeout(spanHoverOpenTimer);
    spanHoverOpenTimer = null;
  }

  function cancelSpanHover(): void {
    intendedSpanHoverId = null;
    activeSpanHoverId = null;
    clearSpanHoverOpenTimer();
  }

  onDestroy(cancelSpanHover);

  function focusTreeRow(treeKey: string): void {
    // The tree is virtualized: wait two frames for the scrolled row to mount.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const el = document.getElementById(`span-tree-row-${treeKey}`);
        el?.focus({ preventScroll: true });
      });
    });
  }

  function moveSelectedSpan(direction: -1 | 1): void {
    if (flatTree.length === 0 || !onSelectSpan) return;

    const currentIndex = flatTree.findIndex((node) => spanKey(node.span) === selectedTreeKey);
    const fallbackIndex = direction === 1 ? 0 : flatTree.length - 1;
    const nextIndex =
      currentIndex === -1
        ? fallbackIndex
        : Math.max(0, Math.min(flatTree.length - 1, currentIndex + direction));
    if (nextIndex === currentIndex) return;

    const nextSpan = flatTree[nextIndex]?.span;
    if (!nextSpan) return;

    const viewport = treeViewportRef;
    if (viewport) {
      const rowTop = nextIndex * TREE_ROW_HEIGHT;
      const rowBottom = rowTop + TREE_ROW_HEIGHT;
      if (rowTop < viewport.scrollTop) {
        viewport.scrollTop = rowTop;
      } else if (rowBottom > viewport.scrollTop + viewport.clientHeight) {
        viewport.scrollTop = rowBottom - viewport.clientHeight;
      }
    }

    onSelectSpan(nextSpan.span_id, nextSpan.trace_id);
    focusTreeRow(spanKey(nextSpan));
  }

  function handleTreeArrowKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || isEditableKeyboardTarget(event.target)) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    moveSelectedSpan(event.key === 'ArrowDown' ? 1 : -1);
  }
</script>

<svelte:window onkeydown={handleTreeArrowKey} />

{#if multiTrace}
  <div
    class="flex shrink-0 items-center gap-1.5 border-b border-border/60 bg-muted/40 px-3 py-1.5 text-micro text-muted-foreground"
    title="The tree now includes spans from every trace in this conversation. Each trace root is labelled."
  >
    <Layers class="size-3 shrink-0" />
    <span class="truncate">{traceOrder.size} traces in this conversation</span>
  </div>
{/if}

<ScrollArea bind:viewportRef={treeViewportRef} class="min-h-0 flex-1 overflow-hidden" style="flex: 1 1 0;">
  <div class="p-2">
    {#if loading}
      <div class="p-4 text-center text-label text-muted-foreground">Loading spans...</div>
    {:else if error}
      <div class="rounded-lg bg-destructive/10 p-4 text-center text-label text-destructive">{error}</div>
    {:else if flatTree.length === 0}
      <div class="p-4 text-center text-label text-muted-foreground">No spans</div>
    {:else}
      <div class="relative" style="height: {virtualTree.totalHeight}px; min-height: {TREE_ROW_HEIGHT}px;">
        <div class="absolute inset-x-0 top-0 flex flex-col" style="transform: translateY({virtualTree.offsetY}px);">
          <div
            class="pointer-events-none absolute inset-x-0 z-10"
            style="top: {-virtualTree.offsetY}px; height: {virtualTree.totalHeight}px;"
            aria-hidden="true"
          >
            {#each selectedTreeEdges as edge (`${edge.parentSpanId}:${edge.childSpanId}`)}
              <span
                class="absolute rounded-bl-md border-b border-l border-primary"
                style="left: {edge.parentColumnRem}rem; top: {edge.parentRowCenterPx}px; width: {edge.childColumnRem - edge.parentColumnRem - TREE_DOT_RADIUS_REM}rem; height: {edge.childRowCenterPx - edge.parentRowCenterPx}px;"
              ></span>
            {/each}
          </div>
          {#each virtualTree.rows as node (spanKey(node.span))}
            {@const treeKey = spanKey(node.span)}
            {@const isRoot = node.depth === 0}
            {@const isSelectedRow = selectedTreeKey === treeKey}
            {@const visualInfo = getSpanVisualInfo(node.span, providerCatalog)}
            {@const usageInfo = spanUsageInfo(node.span)}
            {@const spanDurMs = Math.max(0, node.span.end_ms - node.span.start_ms)}
            {@const spanOffsetMs = Math.max(0, node.span.start_ms - treeIndex.traceStartMs)}
            {@const offsetPct = Math.min(100, (spanOffsetMs / treeIndex.traceTotalDuration) * 100)}
            {@const barWidthPct = Math.max(1, Math.min(100 - offsetPct, (spanDurMs / treeIndex.traceTotalDuration) * 100))}
            <HoverCard.Root
              open={activeSpanHoverId === treeKey}
              onOpenChange={(open) => setSpanHoverOpen(treeKey, open)}
              disabled
              closeDelay={120}
            >
              <HoverCard.Trigger>
                {#snippet child({ props: triggerProps })}
                  {@const mergedTriggerProps = mergeProps(triggerProps, {
                    onpointerenter: () => scheduleSpanHover(treeKey),
                    onpointerleave: () => clearSpanHoverIntent(treeKey),
                    onfocus: () => scheduleSpanHover(treeKey),
                    onblur: () => clearSpanHoverIntent(treeKey),
                  })}
                  <div
                    {...mergedTriggerProps}
                    id={`span-tree-row-${treeKey}`}
                    class="group relative flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md py-0.5 pr-1.5 text-left text-label transition-colors hover:bg-muted/50 {isSelectedRow ? 'bg-primary/10' : 'bg-transparent'}"
                    style="height: {TREE_ROW_HEIGHT}px;"
                    onclick={() => onSelectSpan?.(node.span.span_id, node.span.trace_id)}
                    onkeydown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onSelectSpan?.(node.span.span_id, node.span.trace_id);
                      }
                    }}
                    role="button"
                    tabindex="0"
                  >
                    {#each treeGuideVerticals(node) as lineLeft}
                      <span class="pointer-events-none absolute top-0 w-px bg-border" style="left: {lineLeft}rem; height: {TREE_ROW_HEIGHT}px;" aria-hidden="true"></span>
                    {/each}
                    {#if node.depth > 0}
                      {@const parentCol = treeColumnCenterRem(node.depth - 1)}
                      {#if !node.isLastChild}
                        <span
                          class="pointer-events-none absolute top-0 w-px bg-border"
                          style="left: {parentCol}rem; height: {TREE_ROW_HEIGHT}px;"
                          aria-hidden="true"
                        ></span>
                      {/if}
                      <span
                        class="pointer-events-none absolute top-0 rounded-bl-md border-b border-l border-border"
                        style="left: {parentCol}rem; width: calc({TREE_INDENT_REM}rem - {TREE_DOT_RADIUS_REM}rem); height: {TREE_ROW_HEIGHT / 2}px;"
                        aria-hidden="true"
                      ></span>
                    {/if}
                    {#if node.hasChildren && node.isExpanded}
                      <span
                        class="pointer-events-none absolute w-px bg-border"
                        style="left: {treeColumnCenterRem(node.depth)}rem; top: {TREE_ROW_HEIGHT / 2}px; height: {TREE_ROW_HEIGHT / 2}px;"
                        aria-hidden="true"
                      ></span>
                    {/if}
                    <div class="relative flex min-w-0 flex-1 items-center gap-1.5" style="padding-left: {TREE_START_REM + node.depth * TREE_INDENT_REM}rem">
                      <div
                        class="relative z-10 flex size-4 shrink-0 items-center justify-center overflow-hidden rounded border bg-background {isSelectedRow ? `border-primary/60 bg-background ${visualInfo.iconHref ? 'dark:bg-white' : ''}` : visualInfo.iconHref ? 'border-border bg-background dark:border-transparent dark:bg-white' : visualInfo.boxClass}"
                      >
                        {#if visualInfo.iconHref}
                          <img
                            src={visualInfo.iconHref}
                            alt=""
                            class="size-full object-contain"
                            aria-label={visualInfo.label}
                          />
                        {:else}
                          <visualInfo.icon class="size-3 {isSelectedRow ? 'text-primary' : visualInfo.iconClass}" aria-label={visualInfo.label} />
                        {/if}
                      </div>
                      <div class="trace-tree-content min-w-0 flex-1 overflow-hidden">
                        <div class="flex min-w-0 items-center gap-1.5 overflow-hidden">
                          <span class="min-w-0 shrink truncate text-label font-medium leading-tight {isSelectedRow ? 'text-primary' : 'text-foreground'}">
                            {node.span.name}
                          </span>
                          {#if multiTrace && isRoot}
                            <span
                              class="shrink-0 rounded border border-border bg-muted px-1 py-0.5 text-micro font-semibold leading-none text-muted-foreground"
                              title={`Trace ${traceOrder.get(node.span.trace_id)} · ${node.span.trace_id}`}
                              aria-label={`Trace ${traceOrder.get(node.span.trace_id)}: ${node.span.trace_id}`}
                            >T{traceOrder.get(node.span.trace_id)}</span>
                          {/if}
                          {#if node.span.status === 'ERROR'}
                            <div class="size-1.5 shrink-0 rounded-full bg-destructive" aria-label="Error"></div>
                          {/if}
                          {#if usageInfo.totalTokens !== null || usageInfo.costUsd !== null}
                            <div class="trace-tree-meta flex shrink-0 items-center gap-1 whitespace-nowrap text-micro leading-none">
                              {#if usageInfo.totalTokens !== null}
                                <span
                                  class="trace-tree-token-meta inline-flex h-5 shrink-0 items-center gap-1 font-mono tabular-nums leading-none text-info-muted-foreground"
                                  aria-label={usageInfo.tokenTitle}
                                >
                                  <span class="flex size-3.5 items-center justify-center rounded-sm border border-info/30 bg-info-muted font-sans text-micro font-semibold">T</span>
                                  <span>{formatTokenCount(usageInfo.totalTokens)}</span>
                                </span>
                              {/if}
                              {#if usageInfo.costUsd !== null}
                                <span
                                  class="trace-tree-cost-meta inline-flex h-5 shrink-0 items-center gap-1 font-mono tabular-nums leading-none text-success-muted-foreground"
                                  aria-label={usageInfo.costTitle}
                                >
                                  <span class="flex size-3.5 items-center justify-center rounded-sm border border-success/30 bg-success-muted font-sans text-micro font-semibold">$</span>
                                  <span>{formatMoney(usageInfo.costUsd)}</span>
                                </span>
                              {/if}
                            </div>
                          {/if}
                        </div>
                      </div>
                    </div>
                    {#if showMetrics}
                      <div class="flex w-24 shrink-0 items-center gap-1.5">
                        <span class="w-16 shrink-0 whitespace-nowrap text-right text-micro font-medium tabular-nums text-muted-foreground">{spanDuration(node.span)}</span>
                        <div class="relative h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted" aria-label="Duration relative to trace">
                          <div class="absolute h-full rounded-full {visualInfo.bgClass}" style="left: {offsetPct}%; width: {barWidthPct}%"></div>
                        </div>
                      </div>
                    {/if}

                    <div class="flex w-5 shrink-0 items-center justify-center">
                      {#if node.hasChildren && !isRoot}
                        <button
                          class="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground {isSelectedRow ? 'text-primary hover:bg-primary/20 hover:text-primary' : ''}"
                          onclick={(event) => onToggleExpand?.(treeKey, event)}
                          aria-label={node.isExpanded ? 'Collapse' : 'Expand'}
                        >
                          {#if node.isExpanded}
                            <ChevronDown class="size-3.5" />
                          {:else}
                            <ChevronRight class="size-3.5" />
                          {/if}
                        </button>
                      {/if}
                    </div>
                  </div>
                {/snippet}
              </HoverCard.Trigger>
              <SpanHoverSummary {visualInfo} {usageInfo} span={node.span} />
            </HoverCard.Root>
          {/each}
        </div>
      </div>
      <div class="mt-3 flex flex-col items-center gap-2">
        <div class="text-label text-muted-foreground">
          {treeSpanCountLabel}
        </div>
      </div>
    {/if}
  </div>
</ScrollArea>

<style>
  .trace-tree-content {
    container-type: inline-size;
  }

  @container (max-width: 6rem) {
    .trace-tree-token-meta,
    .trace-tree-cost-meta {
      display: none;
    }
  }

  @container (max-width: 4.5rem) {
    .trace-tree-meta {
      display: none;
    }
  }
</style>
