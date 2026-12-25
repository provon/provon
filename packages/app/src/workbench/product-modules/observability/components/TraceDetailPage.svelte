<script lang="ts">
  import { page } from '$app/state';
  import { afterNavigate, replaceState } from '$app/navigation';
  import { onDestroy, untrack } from 'svelte';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import { apiClient } from '$lib/api/browser-client';
  import { getGatewayProviderCatalog } from '$lib/api/gateway';
  import { EMPTY_GATEWAY_PROVIDER_CATALOG } from '$lib/gateway/provider-catalog';
  import TraceDetailView from './traces/TraceDetailView.svelte';
  import { createTraceDetailSession } from '$lib/observability/detail-session.svelte';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import {
    isTraceDetailViewMode,
    readStoredTraceDetailViewMode,
    resolveTraceDetailViewMode,
    storeTraceDetailViewMode,
    type TraceDetailViewMode,
  } from '$lib/observability/trace-detail-view';
  import {
    findTrajectoryStepIndex,
    flattenTrajectorySteps,
  } from '$lib/observability/trajectory-turns';
  import { findSpanByEventId } from '$lib/observability/trace-anchor';
  import { listTraceSpansPage } from '$lib/api/traces';

  let { data } = $props();
  const projectId = $derived(data.projectId);
  const projectSlug = $derived(data.projectSlug);
  const routeConversationId = $derived(data.conversationId as string);
  const anchorTraceId = $derived((data.anchorTraceId as string | null | undefined) ?? null);
  const anchorEventId = $derived((data.anchorEventId as string | null | undefined) ?? null);
  const anchorStepIndex = $derived(
    (data.anchorStepIndex as number | null | undefined) ?? null,
  );
  /** Lightweight degraded-anchor notice (e.g. "Span not found"). */
  let anchorNotice = $state<string | null>(null);
  let anchorsApplied = false;
  let anchorRequest: AbortController | null = null;
  const session = createTraceDetailSession(() => apiClient.withProject(projectId));
  let openKey: string | null = null;
  let routedSpanId = $state<string | null>(null);
  let routerReady = $state(false);
  let providerCatalog = $state(EMPTY_GATEWAY_PROVIDER_CATALOG);

  afterNavigate(() => {
    routerReady = true;
  });

  $effect(() => {
    const controller = new AbortController();
    const client = apiClient.withProject(projectId);
    providerCatalog = EMPTY_GATEWAY_PROVIDER_CATALOG;
    void getGatewayProviderCatalog(client, controller.signal).then(
      (catalog) => {
        if (!controller.signal.aborted) providerCatalog = catalog;
      },
      () => {},
    );
    return () => controller.abort();
  });

  let preferredView = $state(readStoredTraceDetailViewMode());
  const view = $derived.by(() => {
    const requested = page.url.searchParams.get('view');
    return resolveTraceDetailViewMode({
      requested: isTraceDetailViewMode(requested)
        ? requested
        : (anchorStepIndex === null ? null : 'trajectory'),
      stored: preferredView,
    });
  });

  $effect(() => {
    const active = view;
    const key = JSON.stringify([
      projectId,
      routeConversationId,
      data.spanId,
      anchorStepIndex,
      anchorEventId,
      anchorTraceId,
    ]);
    const target = {
      conversationId: routeConversationId,
      anchorSpanId: data.spanId,
      anchorTraceId,
    };
    untrack(() => {
      if (key !== openKey) {
        openKey = key;
        routedSpanId = (data.spanId as string | null | undefined) ?? null;
        anchorsApplied = false;
        anchorRequest?.abort();
        anchorNotice = null;
        void session.openConversation(target, active);
      } else {
        void session.loadView(active);
      }
    });
  });

  function handleViewChange(next: TraceDetailViewMode): void {
    preferredView = next;
    storeTraceDetailViewMode(next);
    const url = new URL(page.url);
    if (next === 'tree' && anchorStepIndex === null) url.searchParams.delete('view');
    else url.searchParams.set('view', next);
    replaceState(url, page.state);
  }

  // --- Trajectory paging (same-subject growth), with prepend scroll anchoring ---
  let trajectoryViewport: HTMLElement | null = $state(null);
  function handleTrajectoryViewportReady(el: HTMLElement | null): void {
    trajectoryViewport = el;
  }

  async function handleLoadPrev(): Promise<void> {
    if (!session.trajectoryPrevCursor || session.trajectoryLoadingPrev) return;
    const viewport = trajectoryViewport;
    const oldScrollHeight = viewport?.scrollHeight ?? 0;
    const oldScrollTop = viewport?.scrollTop ?? 0;
    await session.loadTrajectoryPage(session.trajectoryPrevCursor, 'prev');
    if (viewport) {
      requestAnimationFrame(() => {
        viewport.scrollTop = oldScrollTop + (viewport.scrollHeight - oldScrollHeight);
      });
    }
  }

  async function handleLoadNext(): Promise<void> {
    if (!session.trajectoryNextCursor || session.trajectoryLoadingNext) return;
    await session.loadTrajectoryPage(session.trajectoryNextCursor, 'next');
  }

  function selectedStepIndex(): number {
    return findTrajectoryStepIndex(
      session.turns,
      session.selectedSpanTraceId ?? session.trace?.traceId ?? '',
      session.selectedSpanId,
    );
  }

  function goToPrevStep(): void {
    const steps = flattenTrajectorySteps(session.turns);
    if (steps.length === 0) return;
    const currentIndex = selectedStepIndex();
    if (currentIndex <= 0) {
      if (session.trajectoryPrevCursor && !session.trajectoryLoadingPrev) void handleLoadPrev();
      return;
    }
    const previousStep = steps[currentIndex - 1];
    if (previousStep) selectSpan(previousStep.model_call.span_id, previousStep.model_call.trace_id);
  }

  function goToNextStep(): void {
    const steps = flattenTrajectorySteps(session.turns);
    if (steps.length === 0) return;
    const currentIndex = selectedStepIndex();
    if (currentIndex === -1 || currentIndex >= steps.length - 1) {
      if (session.trajectoryNextCursor && !session.trajectoryLoadingNext) void handleLoadNext();
      return;
    }
    const nextStep = steps[currentIndex + 1];
    if (nextStep) selectSpan(nextStep.model_call.span_id, nextStep.model_call.trace_id);
  }

  function requestAnchorScroll(): void {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        trajectoryViewport
          ?.querySelector('[data-trajectory-selected="true"]')
          ?.scrollIntoView({ block: 'center' });
      });
    });
  }

  $effect(() => {
    if (view === 'trajectory' && session.subject && anchorStepIndex === null) requestAnchorScroll();
  });

  $effect(() => {
    const stepIndex = anchorStepIndex;
    const eventId = data.spanId ? null : anchorEventId;
    if (anchorsApplied || (stepIndex === null && eventId === null)) return;
    if (stepIndex !== null && !session.subject) return;
    if (stepIndex === null && session.spanSummaries.length === 0) return;
    anchorsApplied = true;
    if (stepIndex !== null) {
      const steps = flattenTrajectorySteps(session.turns);
      const step = steps[stepIndex];
      if (step) {
        selectSpan(step.model_call.span_id, step.model_call.trace_id);
        requestAnchorScroll();
      } else {
        anchorNotice = `Step ${stepIndex + 1} not found in this session.`;
      }
      return;
    }
    if (eventId !== null) {
      const eventTraceId = anchorTraceId ?? session.trace?.traceId ?? null;
      if (eventTraceId) void resolveEventAnchor(eventTraceId, eventId);
      else anchorNotice = 'Span not found';
    }
  });

  async function resolveEventAnchor(anchorTraceId: string, eventId: string): Promise<void> {
    anchorNotice = null;
    const reusableMatch = findSpanByEventId(session.subject?.spanDetails ?? [], eventId);
    if (reusableMatch) {
      selectSpan(reusableMatch.spanId, reusableMatch.traceId);
      requestAnchorScroll();
      return;
    }
    const controller = new AbortController();
    anchorRequest = controller;
    const client = apiClient.withProject(projectId);
    try {
      let cursor: string | null = null;
      do {
        const result = await listTraceSpansPage(client, anchorTraceId, {
          cursor,
          limit: 100,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const match = findSpanByEventId(result.spans, eventId);
        if (match) {
          session.seedSpanDetails(result.spans.filter(
            (span) => span.span_id === match.spanId && span.trace_id === match.traceId,
          ));
          selectSpan(match.spanId, match.traceId);
          requestAnchorScroll();
          return;
        }
        cursor = result.pagination.nextCursor;
      } while (cursor);
      anchorNotice = 'Span not found';
    } catch {
      if (!controller.signal.aborted) {
        anchorNotice = 'Could not load trace spans for the event anchor.';
      }
    }
  }

  const breadcrumbLabel = $derived(session.conversationId ?? routeConversationId);

  $effect(() => {
    setPageBreadcrumb({ label: breadcrumbLabel, pathname: page.url.pathname });
  });

  onDestroy(() => {
    anchorRequest?.abort();
    session.close();
    setPageBreadcrumb(null);
  });

  function selectSpan(spanId: string, traceIdParam?: string): void {
    if (!spanId) return;
    const effectiveTraceId = traceIdParam ?? session.trace?.traceId ?? null;
    if (!effectiveTraceId) return;
    session.selectSpan(spanId, effectiveTraceId);

    if (!routerReady || routedSpanId === spanId) return;
    routedSpanId = spanId;
    replaceState(
      workspaceProjectRoutes.sessionSpan(
        projectSlug,
        session.conversationId ?? routeConversationId,
        spanId,
        { search: page.url.searchParams },
      ),
      page.state,
    );
  }
</script>

<div class="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
  {#if anchorNotice}
    <div
      role="status"
      class="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-warning/10 px-3 py-1.5 text-caption text-warning"
    >
      <span>{anchorNotice}</span>
      <button
        type="button"
        class="ml-auto rounded px-1 text-warning"
        aria-label="Dismiss notice"
        onclick={() => (anchorNotice = null)}
      >
        ×
      </button>
    </div>
  {/if}
  <div class="min-h-0 min-w-0 flex-1">
    <TraceDetailView
      trace={session.trace}
      traceId={session.trace?.traceId ?? anchorTraceId}
      spanSummaries={session.spanSummaries}
      totalSpanCount={session.totalSpanCount}
      loadingSubject={session.loadingSubject}
      subjectError={session.subjectError}
      treeHasMoreSpans={session.treeHasMoreSpans}
      loadingTreePage={session.loadingTreePage}
      treePageError={session.treePageError}
      onLoadMoreTreeSpans={session.loadMoreTreeSpans}
      onLoadConversationSpans={routeConversationId && !session.subject
        ? () => session.loadView('trajectory')
        : null}
      selectedSpanId={session.selectedSpanId}
      selectedSpanTraceId={session.selectedSpanTraceId}
      selectedSpan={session.selectedSpan}
      loadingSelectedSpan={session.loadingSelectedSpan}
      selectedSpanError={session.selectedSpanError}
      autoSelectRoot={(anchorEventId === null && anchorStepIndex === null) || anchorNotice !== null}
      onSelectSpan={selectSpan}
      {view}
      onViewChange={handleViewChange}
      conversationId={session.conversationId ?? routeConversationId}
      trajectoryTurns={session.turns}
      trajectoryLoading={session.trajectoryLoading}
      trajectoryError={session.trajectoryError}
      trajectoryHasPrev={Boolean(session.trajectoryPrevCursor)}
      trajectoryHasNext={Boolean(session.trajectoryNextCursor)}
      trajectoryLoadingPrev={session.trajectoryLoadingPrev}
      trajectoryLoadingNext={session.trajectoryLoadingNext}
      trajectoryPrevError={session.trajectoryPrevError}
      trajectoryNextError={session.trajectoryNextError}
      onTrajectoryLoadPrev={handleLoadPrev}
      onTrajectoryLoadNext={handleLoadNext}
      onPrevStep={goToPrevStep}
      onNextStep={goToNextStep}
      onTrajectoryViewportReady={handleTrajectoryViewportReady}
      resolveStepContent={(traceId, spanId) => session.stepContent(traceId, spanId)}
      isStepContentLoading={session.isContentLoading}
      onEnsureStepContent={session.ensureStepContent}
      trajectoryContentError={session.contentError}
      onRetryStepContent={session.retryFailedContent}
      {providerCatalog}
      presentation="page"
    />
  </div>
</div>
