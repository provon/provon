<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import TraceDetailView from './TraceDetailView.svelte';
  import type { TraceListItem } from '$lib/api/observability-read-model';
  import {
    findTrajectoryStepIndex,
    flattenTrajectorySteps,
  } from '$lib/observability/trajectory-turns';
  import { apiClient } from '$lib/api/browser-client';
  import { createTraceDetailSession } from '$lib/observability/detail-session.svelte';
  import {
    EMPTY_GATEWAY_PROVIDER_CATALOG,
    type GatewayProviderCatalog,
  } from '$lib/gateway/provider-catalog';
  import {
    readStoredTraceDetailViewMode,
    resolveTraceDetailViewMode,
    storeTraceDetailViewMode,
    type TraceDetailViewMode,
  } from '$lib/observability/trace-detail-view';

  let {
    projectId,
    trace = null,
    conversationId = null,
    requestedView = null,
    providerCatalog = EMPTY_GATEWAY_PROVIDER_CATALOG,
    onClose = null,
    onOpenUser = null,
  } = $props<{
    projectId: string;
    trace?: TraceListItem | null;
    conversationId?: string | null;
    requestedView?: TraceDetailViewMode | null;
    providerCatalog?: GatewayProviderCatalog;
    onClose?: (() => void) | null;
    onOpenUser?: ((userId: string) => void) | null;
  }>();

  const session = createTraceDetailSession(() => apiClient.withProject(projectId));
  const traceId = $derived(conversationId ? (session.trace?.traceId ?? null) : (trace?.traceId ?? null));
  let openedKey: string | null = null;
  let viewOverride = $state<{ key: string; view: TraceDetailViewMode } | null>(null);
  const traceKey = $derived(JSON.stringify([projectId, conversationId ?? null, trace?.traceId ?? null]));
  const viewKey = $derived(JSON.stringify([traceKey, requestedView]));
  const activeView = $derived(
    viewOverride?.key === viewKey
      ? viewOverride.view
      : resolveTraceDetailViewMode({ requested: requestedView, stored: readStoredTraceDetailViewMode() }),
  );

  $effect(() => {
    const targetConversationId = conversationId?.trim() || null;
    const id = trace?.traceId ?? null;
    const key = traceKey;
    const summary = trace ?? undefined;
    const view = activeView;
    if (!targetConversationId && !id) return;
    untrack(() => {
      if (openedKey !== key) {
        openedKey = key;
        if (targetConversationId) {
          void session.openConversation({ conversationId: targetConversationId }, view);
        } else if (id) {
          void session.openTrace({ traceId: id, summary }, view);
        }
      } else {
        void session.loadView(view);
      }
    });
  });

  onDestroy(session.close);

  function handleViewChange(next: TraceDetailViewMode): void {
    viewOverride = { key: viewKey, view: next };
    storeTraceDetailViewMode(next);
  }

  // --- Trajectory paging with prepend scroll anchoring ---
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

  function currentStepIndex(): number {
    return findTrajectoryStepIndex(
      session.turns,
      session.selectedSpanTraceId ?? traceId ?? '',
      session.selectedSpanId,
    );
  }

  function goToPrevStep(): void {
    const steps = flattenTrajectorySteps(session.turns);
    const index = currentStepIndex();
    if (index > 0) {
      const step = steps[index - 1];
      if (step) session.selectSpan(step.model_call.span_id, step.model_call.trace_id);
    } else if (session.trajectoryPrevCursor) {
      void handleLoadPrev();
    }
  }

  function goToNextStep(): void {
    const steps = flattenTrajectorySteps(session.turns);
    const index = currentStepIndex();
    if (index >= 0 && index < steps.length - 1) {
      const step = steps[index + 1];
      if (step) session.selectSpan(step.model_call.span_id, step.model_call.trace_id);
    } else if (session.trajectoryNextCursor) {
      void handleLoadNext();
    }
  }

  // Center the anchor step once its trajectory window arrives.
  let anchorScrolledTraceId: string | null = $state(null);
  $effect(() => {
    if (activeView !== 'trajectory' || session.turns.length === 0) return;
    if (anchorScrolledTraceId === traceId) return;
    anchorScrolledTraceId = traceId;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        trajectoryViewport
          ?.querySelector('[data-trajectory-selected="true"]')
          ?.scrollIntoView({ block: 'center' });
      });
    });
  });
</script>

<div class="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-card">
  <div class="min-h-0 flex-1 overflow-hidden">
<TraceDetailView
  trace={session.trace ?? trace}
  {traceId}
  spanSummaries={session.spanSummaries}
  totalSpanCount={session.totalSpanCount}
  loadingSubject={session.loadingSubject}
  subjectError={session.subjectError}
  treeHasMoreSpans={session.treeHasMoreSpans}
  loadingTreePage={session.loadingTreePage}
  treePageError={session.treePageError}
  onLoadMoreTreeSpans={session.loadMoreTreeSpans}
  onLoadConversationSpans={session.conversationId && !session.subject ? () => session.loadView('trajectory') : null}
  selectedSpanId={session.selectedSpanId}
  selectedSpanTraceId={session.selectedSpanTraceId}
  selectedSpan={session.selectedSpan}
  loadingSelectedSpan={session.loadingSelectedSpan}
  selectedSpanError={session.selectedSpanError}
  onSelectSpan={session.selectSpan}
  view={activeView}
  onViewChange={handleViewChange}
  conversationId={session.conversationId}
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
  {onClose}
  {onOpenUser}
/>
  </div>
</div>
