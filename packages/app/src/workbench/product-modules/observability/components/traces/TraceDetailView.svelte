<script lang="ts">
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import * as Resizable from '$lib/components/ui/resizable';
  import { goto } from '$app/navigation';
  import type { OTelSpan } from '@provon/telemetry-schema';
  import type { TraceSpanSummary } from '@provon/observability/trace/overview';
  import type { TraceListItem } from '$lib/api/observability-read-model';
  import type { ConversationTrajectoryTurn } from '@provon/observability/conversation/trajectory-read-model';
  import type {
    TrajectoryStepContent,
    TrajectoryStepContentRef,
  } from '@provon/observability/conversation/trajectory-outline';
  import { traceListItemAdapter } from '$lib/observability/summary-adapter';
  import { forestSignature } from '$lib/observability/span-forest';
  import { activeProject } from '$lib/workspace/state';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import {
    EMPTY_GATEWAY_PROVIDER_CATALOG,
    type GatewayProviderCatalog,
  } from '$lib/gateway/provider-catalog';
  import FileTerminal from '@lucide/svelte/icons/file-terminal';
  import TrajectoryPane from './TrajectoryPane.svelte';
  import SpanTree from './SpanTree.svelte';
  import SpanDetail from './SpanDetail.svelte';
  import TraceViewToolbar from './TraceViewToolbar.svelte';
  import TraceIdentifiersPopover from './TraceIdentifiersPopover.svelte';
  import { toolCallContextById, type ToolCallContext } from './chat-message';
  import { findTrajectoryStepIndex, flattenTrajectorySteps } from '$lib/observability/trajectory-turns';
  import {
    buildSpanTreeIndex,
    flattenSpanTree,
    findTerminalAnswerSpan,
    isEditableKeyboardTarget,
    spanKey,
    traceSpanNodeToDisplaySpan,
  } from './span-tree-model';
  import {
    entityHref,
    isPlaceholderEntity,
    spanEntityIds,
  } from './span-detail-model';
  import { firstPresent } from './span-tree-model';

  const SEARCH_DEBOUNCE_MS = 120;
  const SPAN_DETAIL_LOADING_DELAY_MS = 250;

  let {
    trace = null,
    traceId = null,
    spanSummaries = [],
    totalSpanCount = null,
    loadingSubject = false,
    subjectError = null,
    treeHasMoreSpans = false,
    loadingTreePage = false,
    treePageError = null,
    onLoadMoreTreeSpans = null,
    onLoadConversationSpans = null,
    selectedSpanId = null,
    selectedSpanTraceId = null,
    selectedSpan = null,
    loadingSelectedSpan = false,
    selectedSpanError = null,
    autoSelectRoot = true,
    onSelectSpan = null,
    providerCatalog = EMPTY_GATEWAY_PROVIDER_CATALOG,
    canNavigatePreviousTrace = false,
    canNavigateNextTrace = false,
    onPreviousTrace = null,
    onNextTrace = null,
    onClose = null,
    presentation,
    view = 'trajectory',
    onViewChange = null,
    conversationId = null,
    trajectoryTurns = [],
    trajectoryLoading = false,
    trajectoryError = null,
    trajectoryHasPrev = false,
    trajectoryHasNext = false,
    trajectoryLoadingPrev = false,
    trajectoryLoadingNext = false,
    trajectoryPrevError = null,
    trajectoryNextError = null,
    onTrajectoryLoadPrev = null,
    onTrajectoryLoadNext = null,
    onPrevStep = null,
    onNextStep = null,
    onTrajectoryViewportReady = null,
    resolveStepContent = null,
    isStepContentLoading = null,
    onEnsureStepContent = null,
    trajectoryContentError = null,
    onRetryStepContent = null,
  } = $props<{
    trace?: TraceListItem | null;
    traceId?: string | null;
    spanSummaries?: TraceSpanSummary[];
    totalSpanCount?: number | null;
    loadingSubject?: boolean;
    subjectError?: string | null;
    treeHasMoreSpans?: boolean;
    loadingTreePage?: boolean;
    treePageError?: string | null;
    onLoadMoreTreeSpans?: (() => void | Promise<void>) | null;
    onLoadConversationSpans?: (() => void | Promise<void>) | null;
    selectedSpanId?: string | null;
    selectedSpanTraceId?: string | null;
    selectedSpan?: OTelSpan | null;
    loadingSelectedSpan?: boolean;
    selectedSpanError?: string | null;
    autoSelectRoot?: boolean;
    onSelectSpan?: ((spanId: string, traceId?: string) => void) | null;
    providerCatalog?: GatewayProviderCatalog;
    canNavigatePreviousTrace?: boolean;
    canNavigateNextTrace?: boolean;
    onPreviousTrace?: (() => void) | null;
    onNextTrace?: (() => void) | null;
    onClose?: (() => void) | null;
    presentation: 'page' | 'drawer';
    view?: 'tree' | 'trajectory';
    onViewChange?: ((view: 'tree' | 'trajectory') => void) | null;
    conversationId?: string | null;
    trajectoryTurns?: ConversationTrajectoryTurn[];
    trajectoryLoading?: boolean;
    trajectoryError?: string | null;
    trajectoryHasPrev?: boolean;
    trajectoryHasNext?: boolean;
    trajectoryLoadingPrev?: boolean;
    trajectoryLoadingNext?: boolean;
    trajectoryPrevError?: string | null;
    trajectoryNextError?: string | null;
    onTrajectoryLoadPrev?: (() => void | Promise<void>) | null;
    onTrajectoryLoadNext?: (() => void | Promise<void>) | null;
    onPrevStep?: (() => void) | null;
    onNextStep?: (() => void) | null;
    onTrajectoryViewportReady?: ((el: HTMLElement | null) => void) | null;
    resolveStepContent?:
      | ((traceId: string, spanId: string) => TrajectoryStepContent | null)
      | null;
    isStepContentLoading?: ((traceId: string, spanId: string) => boolean) | null;
    onEnsureStepContent?: ((ref: TrajectoryStepContentRef) => void) | null;
    trajectoryContentError?: string | null;
    onRetryStepContent?: (() => void) | null;
  }>();

  // --- Tree model (pure projection of the summaries + controlled expansion) --
  const spans = $derived.by(() => spanSummaries.map(traceSpanNodeToDisplaySpan));
  const treeIndex = $derived.by(() => buildSpanTreeIndex(spans));
  const forestSig = $derived(forestSignature(conversationId, spanSummaries));
  const resolvedTrace = $derived.by(
    () =>
      trace ??
      traceListItemAdapter.fromSpanSummaries({
        traceId: traceId ?? treeIndex.rootSpan?.trace_id ?? null,
        rootSpanName: treeIndex.rootSpan?.name ?? traceId ?? 'Trace',
        environment: treeIndex.environment,
        startedAt: treeIndex.traceStartMs,
        spanCount: spans.length,
        errorSpanCount: treeIndex.errorSpanCount,
        durationMs: spans.length === 0 ? null : treeIndex.traceTotalDuration,
        modelId: treeIndex.modelId,
        provider: treeIndex.provider,
        spanType: treeIndex.spanType,
      }),
  );
  const effectiveTraceId = $derived(resolvedTrace.traceId ?? traceId ?? spans[0]?.trace_id ?? null);
  const sessionConversationId = $derived(
    conversationId ?? resolvedTrace.conversationId ?? effectiveTraceId ?? null,
  );
  const selectedTreeKey = $derived(
    selectedSpanId === null
      ? null
      : `${selectedSpanTraceId ?? effectiveTraceId ?? ''}:${selectedSpanId}`,
  );
  const detailHref = $derived(
    sessionConversationId && $activeProject
      ? workspaceProjectRoutes.session($activeProject.slug, sessionConversationId)
      : null,
  );
  const activeSpan = $derived(
    selectedTreeKey
      ? selectedSpan ?? treeIndex.spanById.get(selectedTreeKey) ?? null
      : null,
  );
  // Structural route to the trace's final model reply, used by the Output pane
  // when the selected span (typically the workflow root) carries no payload.
  const terminalAnswer = $derived(findTerminalAnswerSpan(spans, effectiveTraceId));
  function openTerminalAnswer(): void {
    if (!terminalAnswer) return;
    onSelectSpan?.(terminalAnswer.spanId, terminalAnswer.traceId);
  }

  let expandedSpanIds = $state<Set<string>>(new Set());
  let initializedForestSig: string | null = $state(null);

  // A newly loaded forest starts fully expanded. The tree may contain hundreds
  // of spans, but expansion only changes the flat view model; SpanTree's virtual
  // window keeps mounted DOM proportional to the viewport rather than tree size.
  // Same-subject trajectory paging does not change the forest signature and
  // therefore preserves subsequent user expansion choices.
  $effect(() => {
    const signature = forestSig;
    if (spanSummaries.length === 0) {
      if (initializedForestSig !== null) {
        expandedSpanIds = new Set();
        initializedForestSig = null;
      }
      return;
    }
    if (initializedForestSig === signature) return;
    expandedSpanIds = new Set(treeIndex.collapsibleKeys);
    initializedForestSig = signature;
  });

  // Auto-select the root when nothing is selected yet.
  $effect(() => {
    if (autoSelectRoot && spans.length > 0 && selectedSpanId === null) {
      const root = treeIndex.rootSpan ?? spans[0];
      if (root?.span_id) onSelectSpan?.(root.span_id, root.trace_id);
    }
  });

  function toggleExpand(treeKey: string) {
    if (!treeIndex.collapsibleKeys.has(treeKey)) return;
    const next = new Set(expandedSpanIds);
    if (next.has(treeKey)) next.delete(treeKey);
    else next.add(treeKey);
    expandedSpanIds = next;
  }

  const isAllCollapsed = $derived(expandedSpanIds.size === 0);
  const toggleAllSpansLabel = $derived(
    isAllCollapsed ? 'Expand all nested spans' : 'Collapse all nested spans',
  );
  function toggleAllSpans(): void {
    expandedSpanIds = isAllCollapsed ? new Set(treeIndex.collapsibleKeys) : new Set();
  }

  // --- Tree search (shared with the Trajectory pane) ---
  let treeSearchQuery: string = $state('');
  // The toolbar has a two-state search (icon ↔ expanded input). Owned here so
  // global keys can drive it.
  let treeSearchActive: boolean = $state(false);
  let debouncedTreeSearchQuery: string = $state('');
  let treeShowMetrics: boolean = $state(true);

  $effect(() => {
    const query = treeSearchQuery.trim();
    const timer = setTimeout(() => {
      debouncedTreeSearchQuery = query;
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  });

  const flatTree = $derived(
    flattenSpanTree(treeIndex, expandedSpanIds, debouncedTreeSearchQuery),
  );

  function toggleTreeMetrics(): void {
    treeShowMetrics = !treeShowMetrics;
  }
  function focusSearchInput(): void {
    const input = document.querySelector<HTMLInputElement>('[data-trace-search-input]');
    input?.focus();
    input?.select();
  }

  // --- Trajectory step collapse ---
  let trajectoryShowMetrics: boolean = $state(true);
  let collapsedTrajectoryStepKeys: Set<string> = $state(new Set());
  let collapseAllTrajectorySteps: boolean = $state(false);
  let initializedTrajectorySubjectKey: string | null = $state(null);

  const isTrajectoryView = $derived(view === 'trajectory');
  const activeTrajectoryTraceId = $derived(selectedSpanTraceId ?? effectiveTraceId);
  const currentTrajectoryStepIndex = $derived.by(() => {
    if (!isTrajectoryView) return -1;
    return findTrajectoryStepIndex(trajectoryTurns, activeTrajectoryTraceId, selectedSpanId);
  });
  const trajectorySteps = $derived(flattenTrajectorySteps(trajectoryTurns));
  // Tool-call context for the SpanDetail tool pane is assembled from the
  // on-demand step content that has actually been resolved; outlines never
  // carry arguments.
  const trajectoryToolCallsById = $derived.by(() => {
    const contexts = new Map<string, ToolCallContext>();
    for (const step of trajectorySteps) {
      const content = resolveStepContent?.(
        step.model_call.trace_id,
        step.model_call.span_id,
      );
      if (!content) continue;
      const stepContexts = toolCallContextById([
        ...content.input_messages,
        ...content.output_messages,
      ]);
      for (const [id, context] of stepContexts) contexts.set(id, context);
    }
    return contexts;
  });
  const trajectoryStepKeys = $derived(
    trajectorySteps.map((step) => `${step.model_call.trace_id}:${step.model_call.span_id}`),
  );
  const areAllTrajectoryStepsCollapsed = $derived(
    trajectoryStepKeys.length > 0 &&
      trajectoryStepKeys.every((key) => collapsedTrajectoryStepKeys.has(key)),
  );
  const toggleAllTrajectoryStepsLabel = $derived(
    areAllTrajectoryStepsCollapsed ? 'Expand all steps' : 'Collapse all steps',
  );
  const toggleTreeMetricsLabel = $derived(
    treeShowMetrics ? 'Hide metrics in trace tree' : 'Show metrics in trace tree',
  );

  // --- Single view of the toolbar expand/metrics actions (dispatched by view) ---
  const toolbarAllCollapsed = $derived(
    isTrajectoryView ? areAllTrajectoryStepsCollapsed : isAllCollapsed,
  );
  const toolbarToggleAllDisabled = $derived(
    isTrajectoryView ? trajectoryStepKeys.length === 0 : treeIndex.collapsibleKeys.size === 0,
  );
  const toolbarToggleAllLabel = $derived(
    isTrajectoryView ? toggleAllTrajectoryStepsLabel : toggleAllSpansLabel,
  );
  function toolbarToggleAll(): void {
    if (isTrajectoryView) toggleAllTrajectorySteps();
    else toggleAllSpans();
  }
  const toolbarMetricsOn = $derived(
    isTrajectoryView ? trajectoryShowMetrics : treeShowMetrics,
  );
  const toolbarMetricsLabel = $derived(
    isTrajectoryView
      ? trajectoryShowMetrics
        ? 'Hide step metrics'
        : 'Show step metrics'
      : toggleTreeMetricsLabel,
  );
  function toolbarToggleMetrics(): void {
    if (isTrajectoryView) trajectoryShowMetrics = !trajectoryShowMetrics;
    else toggleTreeMetrics();
  }
  const canNavigatePrevStep = $derived(currentTrajectoryStepIndex > 0 || trajectoryHasPrev);
  const canNavigateNextStep = $derived(
    (currentTrajectoryStepIndex >= 0 &&
      currentTrajectoryStepIndex < trajectorySteps.length - 1) ||
      trajectoryHasNext,
  );

  function trajectoryStepKey(traceId: string, spanId: string): string {
    return `${traceId}:${spanId}`;
  }
  function toggleTrajectoryStep(traceId: string, spanId: string): void {
    const key = trajectoryStepKey(traceId, spanId);
    const next = new Set(collapsedTrajectoryStepKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    collapsedTrajectoryStepKeys = next;
    collapseAllTrajectorySteps =
      trajectoryStepKeys.length > 0 && trajectoryStepKeys.every((stepKey) => next.has(stepKey));
  }
  function toggleAllTrajectorySteps(): void {
    if (areAllTrajectoryStepsCollapsed) {
      collapseAllTrajectorySteps = false;
      collapsedTrajectoryStepKeys = new Set();
    } else {
      collapseAllTrajectorySteps = true;
      collapsedTrajectoryStepKeys = new Set(trajectoryStepKeys);
    }
  }
  function handleTrajectorySpanSelect(traceId: string, spanId: string): void {
    if (!spanId) return;
    onSelectSpan?.(spanId, traceId);
  }

  $effect(() => {
    const subjectKey = conversationId ?? effectiveTraceId;
    const available = new Set(trajectoryStepKeys);

    // A new trajectory subject starts fully expanded. Subsequent paging for the
    // same subject only reconciles removed/added keys and preserves explicit
    // user collapses. Content hydration remains viewport-gated in TrajectoryPane.
    if (subjectKey !== initializedTrajectorySubjectKey) {
      initializedTrajectorySubjectKey = subjectKey;
      collapseAllTrajectorySteps = false;
      collapsedTrajectoryStepKeys = new Set();
      return;
    }

    const next = collapseAllTrajectorySteps
      ? available
      : new Set([...collapsedTrajectoryStepKeys].filter((key) => available.has(key)));
    if (
      next.size !== collapsedTrajectoryStepKeys.size ||
      [...next].some((key) => !collapsedTrajectoryStepKeys.has(key))
    ) {
      collapsedTrajectoryStepKeys = next;
    }
  });

  // --- Selected span detail skeleton ---
  let showSpanDetailSkeleton: boolean = $state(false);
  const activeSpanIsLoading = $derived(Boolean(selectedSpanId && loadingSelectedSpan));
  $effect(() => {
    if (!activeSpanIsLoading) {
      showSpanDetailSkeleton = false;
      return;
    }
    const timer = setTimeout(() => {
      showSpanDetailSkeleton = true;
    }, SPAN_DETAIL_LOADING_DELAY_MS);
    return () => clearTimeout(timer);
  });

  // --- Header identifiers (page presentation) ---
  const headerEntityIds = $derived(spanEntityIds(activeSpan));
  const headerUserId = $derived(
    firstPresent([
      headerEntityIds.userId,
      resolvedTrace.userId,
      resolvedTrace.userHash,
    ]) ?? 'anonymous',
  );
  const headerConversationId = $derived(
    firstPresent([headerEntityIds.conversationId, resolvedTrace.conversationId]) ?? '—',
  );
  const hasUserIdentity = $derived(!isPlaceholderEntity(headerUserId));
  const conversationHref = $derived(
    entityHref('conversation', headerConversationId, $activeProject?.slug ?? null),
  );
  const userHref = $derived(entityHref('user', headerUserId, $activeProject?.slug ?? null));
  const spanSessionId = $derived(
    headerConversationId === '—' ? effectiveTraceId : headerConversationId,
  );
  const spanHref = $derived(
    spanSessionId && activeSpan?.span_id && $activeProject
      ? workspaceProjectRoutes.sessionSpan(
          $activeProject.slug,
          spanSessionId,
          activeSpan.span_id,
        )
      : null,
  );

  // --- Global keyboard shortcuts (arrows live in SpanTree / SpanDetail) ---
  function handleTraceKeyboardShortcutCapture(event: KeyboardEvent): void {
    if (!treeSearchActive || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    treeSearchQuery = '';
    treeSearchActive = false;
  }

  function handleTraceKeyboardShortcut(event: KeyboardEvent): void {
    if (event.defaultPrevented || isEditableKeyboardTarget(event.target)) return;

    const hasModifier = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
    const key = event.key.toLowerCase();

    if (!hasModifier) {
      if (event.key === '/') {
        event.preventDefault();
        treeSearchActive = true;
        focusSearchInput();
        return;
      }
      if (key === 'c') {
        event.preventDefault();
        if (!toolbarToggleAllDisabled) toolbarToggleAll();
        return;
      }
      if (key === 'm') {
        event.preventDefault();
        toolbarToggleMetrics();
        return;
      }
      if (isTrajectoryView) {
        if (key === 'j' && canNavigateNextStep) {
          event.preventDefault();
          onNextStep?.();
          return;
        }
        if (key === 'k' && canNavigatePrevStep) {
          event.preventDefault();
          onPrevStep?.();
          return;
        }
      } else {
        if (key === 'j' && canNavigateNextTrace) {
          event.preventDefault();
          onNextTrace?.();
          return;
        }
        if (key === 'k' && canNavigatePreviousTrace) {
          event.preventDefault();
          onPreviousTrace?.();
          return;
        }
      }
      if (key === 'e' && detailHref) {
        event.preventDefault();
        goto(detailHref);
        return;
      }
    }
  }
</script>

<svelte:window
  onkeydowncapture={handleTraceKeyboardShortcutCapture}
  onkeydown={handleTraceKeyboardShortcut}
/>

<div class="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden {presentation === 'page' ? 'gap-6 bg-background' : 'bg-card'}">
  <Tooltip.Provider delayDuration={200}>
  {#if presentation === 'page'}
    <div class="flex shrink-0 items-center gap-2.5">
      <span class="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
        <FileTerminal class="size-3.5" />
      </span>
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <h1 class="min-w-0 truncate text-title-lg font-medium text-foreground">{resolvedTrace.rootSpanName}</h1>
        {#if resolvedTrace.environments[0]}
          <Badge variant="outline" class="font-mono font-normal">{resolvedTrace.environments[0]}</Badge>
        {/if}
      </div>
      <TraceIdentifiersPopover
        traceId={effectiveTraceId}
        conversationId={headerConversationId === '—' ? null : headerConversationId}
        spanId={activeSpan?.span_id ?? selectedSpanId}
        userId={hasUserIdentity ? headerUserId : null}
        traceHref={detailHref}
        {conversationHref}
        {spanHref}
        {userHref}
      />
    </div>
  {/if}

  <div
    class="min-h-0 flex-1 overflow-hidden {presentation === 'page'
      ? 'rounded-md border border-border'
      : ''}"
  >
  <Resizable.PaneGroup direction="horizontal" class="h-full min-h-0 w-full min-w-0">
    <Resizable.Pane defaultSize={presentation === 'drawer' ? 35 : 30} minSize={presentation === 'drawer' ? 30 : 25} class="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background z-10 shadow-[1px_0_10px_rgba(0,0,0,0.05)]">
    <TraceViewToolbar
      {view}
      {onViewChange}
      bind:searchQuery={treeSearchQuery}
      bind:searchActive={treeSearchActive}
      allCollapsed={toolbarAllCollapsed}
      toggleAllDisabled={toolbarToggleAllDisabled}
      toggleAllLabel={toolbarToggleAllLabel}
      onToggleAll={toolbarToggleAll}
      metricsOn={toolbarMetricsOn}
      metricsLabel={toolbarMetricsLabel}
      onToggleMetrics={toolbarToggleMetrics}
      {presentation}
      {canNavigatePreviousTrace}
      {canNavigateNextTrace}
      {onPreviousTrace}
      {onNextTrace}
      detailHref={detailHref}
    />

    {#if view === 'tree'}
      <SpanTree
        {spans}
        {treeIndex}
        {flatTree}
        {selectedTreeKey}
        expandedKeys={expandedSpanIds}
        showMetrics={treeShowMetrics}
        loading={loadingSubject}
        error={subjectError}
        {providerCatalog}
        {onSelectSpan}
        onToggleExpand={(treeKey) => toggleExpand(treeKey)}
      />
      {#if !loadingSubject && (treeHasMoreSpans || onLoadConversationSpans)}
        <div class="flex shrink-0 flex-wrap items-center gap-1 border-t border-border px-2 py-1">
          {#if treeHasMoreSpans}
            <Button variant="ghost" size="sm" disabled={loadingTreePage} onclick={onLoadMoreTreeSpans ?? undefined}>
              {loadingTreePage ? 'Loading spans…' : 'Load more trace spans'}
            </Button>
          {/if}
          {#if onLoadConversationSpans}
            <Button variant="ghost" size="sm" disabled={trajectoryLoading} onclick={onLoadConversationSpans}>
              {trajectoryLoading ? 'Loading conversation…' : 'Load conversation spans'}
            </Button>
          {/if}
          {#if treePageError || (onLoadConversationSpans && trajectoryError)}
            <span role="status" class="text-caption text-destructive">{treePageError ?? trajectoryError}</span>
          {/if}
        </div>
      {/if}
    {/if}
    {#if view === 'trajectory'}
      <TrajectoryPane
        turns={trajectoryTurns}
        loading={trajectoryLoading}
        error={trajectoryError}
        hasPrev={trajectoryHasPrev}
        hasNext={trajectoryHasNext}
        loadingPrev={trajectoryLoadingPrev}
        loadingNext={trajectoryLoadingNext}
        prevError={trajectoryPrevError}
        nextError={trajectoryNextError}
        showMetrics={trajectoryShowMetrics}
        collapsedStepKeys={collapsedTrajectoryStepKeys}
        onToggleStep={toggleTrajectoryStep}
        searchQuery={treeSearchQuery}
        selectedSpanTraceId={activeTrajectoryTraceId}
        {selectedSpanId}
        onLoadPrev={() => void onTrajectoryLoadPrev?.()}
        onLoadNext={() => void onTrajectoryLoadNext?.()}
        onViewportReady={onTrajectoryViewportReady}
        onSelectSpan={handleTrajectorySpanSelect}
        resolveStepContent={(traceId, spanId) => resolveStepContent?.(traceId, spanId) ?? null}
        isStepContentLoading={(traceId, spanId) => isStepContentLoading?.(traceId, spanId) ?? false}
        onEnsureStepContent={(ref) => onEnsureStepContent?.(ref)}
        contentError={trajectoryContentError}
        onRetryContent={onRetryStepContent}
      />
    {/if}
    </Resizable.Pane>

    <Resizable.Handle withHandle />

    <Resizable.Pane defaultSize={presentation === 'drawer' ? 65 : 70} minSize={35} class="relative flex h-full min-w-0 flex-col overflow-hidden bg-background">
      <SpanDetail
        span={activeSpan}
        fallbackTrace={resolvedTrace}
        {providerCatalog}
        error={selectedSpanError}
        showSkeleton={showSpanDetailSkeleton}
        {presentation}
        effectiveTraceId={effectiveTraceId}
        selectedSpanId={selectedSpanId}
        toolCallsById={trajectoryToolCallsById}
        traceHref={detailHref}
        loading={loadingSubject}
        {onClose}
        terminalAnswerSpanId={terminalAnswer?.spanId ?? null}
        onOpenTerminalAnswer={openTerminalAnswer}
      />
    </Resizable.Pane>
  </Resizable.PaneGroup>
  </div>
  </Tooltip.Provider>
</div>
