<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import type { AgentTaskRun } from '@provon/tasks/tasks';
  import { apiClient } from '$lib/api/browser-client';
  import { getGatewayProviderCatalog } from '$lib/api/gateway';
  import {
    EMPTY_GATEWAY_PROVIDER_CATALOG,
    type GatewayProviderCatalog,
  } from '$lib/gateway/provider-catalog';
  import { createTraceDetailSession } from '$lib/observability/detail-session.svelte';
  import { openTraceExplorerUser } from '$lib/observability/trace-explorer.svelte';
  import {
    findTrajectoryStepIndex,
    flattenTrajectorySteps,
  } from '$lib/observability/trajectory-turns';
  import { Button } from '$lib/components/ui/button';
  import { Spinner } from '$lib/components/ui/spinner';
  import TraceDetailView from '../../observability/components/traces/TraceDetailView.svelte';
  import { resolveTaskRunConversationId } from './task-session';
  import { isTerminalAgentTaskRunStatus } from './task-view';

  const RESOLVE_RETRY_MS = 3_000;

  let {
    projectId,
    run,
    sessionId = null,
    view,
  }: {
    projectId: string;
    run: AgentTaskRun | null;
    /** Agent session id from the run result or the live session message. */
    sessionId?: string | null;
    view: 'trajectory' | 'tree';
  } = $props();

  const session = createTraceDetailSession(() => apiClient.withProject(projectId));
  let providerCatalog = $state<GatewayProviderCatalog>(EMPTY_GATEWAY_PROVIDER_CATALOG);
  let conversationId = $state<string | null>(null);
  let resolving = $state(false);
  let resolveError = $state<string | null>(null);
  let retryNonce = $state(0);
  let openKey: string | null = null;
  let resolvedRunKey: string | null = null;
  let resolvedNonce = 0;

  const active = $derived(run !== null && !isTerminalAgentTaskRunStatus(run.status));
  const sessionIdValue = $derived(sessionId?.trim() || null);
  const runKey = $derived(run ? `${run.id}:${run.agent}:${sessionIdValue ?? ''}` : '');
  const waitingForTraces = $derived(
    active && Boolean(sessionIdValue) && !conversationId && !resolveError && !resolving,
  );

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

  $effect(() => {
    const key = runKey;
    const currentSessionId = sessionIdValue;
    const nonce = retryNonce;
    const currentRun = untrack(() => run);
    if (!currentRun || !currentSessionId) {
      if (resolvedRunKey !== key) {
        resolvedRunKey = key;
        resolvedNonce = nonce;
        conversationId = null;
        resolving = false;
        resolveError = null;
        openKey = null;
        untrack(() => session.close());
      }
      return;
    }
    if (resolvedRunKey === key && resolvedNonce === nonce) return;
    resolvedRunKey = key;
    resolvedNonce = nonce;
    resolveError = null;
    conversationId = null;
    resolving = true;
    openKey = null;
    untrack(() => session.close());
    let cancelled = false;
    void resolveTaskRunConversationId(
      apiClient.withProject(projectId),
      currentRun,
      currentSessionId,
    ).then(
      (id) => {
        if (cancelled) return;
        resolving = false;
        conversationId = id;
      },
      (cause: unknown) => {
        if (cancelled) return;
        resolving = false;
        resolveError = cause instanceof Error ? cause.message : 'Could not look up this run trace.';
      },
    );
    return () => {
      cancelled = true;
    };
  });

  // Telemetry from the agent can land after the run announces its session;
  // keep checking the traces system while the run is still active.
  $effect(() => {
    if (!active || !sessionIdValue || conversationId || resolveError || resolving) return;
    const timer = setInterval(() => {
      retryNonce += 1;
    }, RESOLVE_RETRY_MS);
    return () => clearInterval(timer);
  });

  $effect(() => {
    const id = conversationId;
    const activeView = view;
    if (!id) return;
    untrack(() => {
      const key = `${projectId}:${id}`;
      if (openKey !== key) {
        openKey = key;
        void session.openConversation({ conversationId: id }, activeView);
      } else {
        void session.loadView(activeView);
      }
    });
  });

  onDestroy(() => session.close());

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

  function selectSpan(spanId: string, traceId?: string): void {
    if (!spanId) return;
    const effectiveTraceId = traceId ?? session.trace?.traceId ?? null;
    if (!effectiveTraceId) return;
    session.selectSpan(spanId, effectiveTraceId);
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
</script>

{#if run && !sessionIdValue && active}
  <div class="flex h-full min-h-0 items-center justify-center gap-2 text-label text-muted-foreground" role="status">
    <Spinner class="size-4" />
    <span>Waiting for the agent to report this run…</span>
  </div>
{:else if !run || !sessionIdValue}
  <div class="flex h-full min-h-0 items-center justify-center p-8 text-center">
    <div class="max-w-sm">
      <p class="m-0 text-title font-medium text-foreground">No trace recorded for this run</p>
      <p class="m-0 mt-1.5 text-label leading-copy text-muted-foreground">
        Trajectory and Tree appear after the agent reports a trace for this run.
      </p>
    </div>
  </div>
{:else if resolving || waitingForTraces}
  <div class="flex h-full min-h-0 items-center justify-center gap-2 text-label text-muted-foreground" role="status">
    <Spinner class="size-4" />
    <span>Loading run trace…</span>
  </div>
{:else if resolveError}
  <div class="flex h-full min-h-0 items-center justify-center p-8 text-center">
    <div class="flex max-w-sm flex-col items-center gap-3">
      <p class="m-0 text-title font-medium text-foreground">Could not load this run trace</p>
      <p class="m-0 text-label leading-copy text-muted-foreground">{resolveError}</p>
      <Button variant="outline" size="sm" onclick={() => (retryNonce += 1)}>Try again</Button>
    </div>
  </div>
{:else if !conversationId}
  <div class="flex h-full min-h-0 items-center justify-center p-8 text-center">
    <div class="max-w-sm">
      <p class="m-0 text-title font-medium text-foreground">Trace not available yet</p>
      <p class="m-0 mt-1.5 text-label leading-copy text-muted-foreground">
        Provon has not received telemetry for this run's trace. Trajectory and Tree appear once
        the agent's telemetry is ingested.
      </p>
    </div>
  </div>
{:else}
  <div class="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-card">
    <TraceDetailView
      trace={session.trace}
      traceId={session.trace?.traceId ?? null}
      spanSummaries={session.spanSummaries}
      totalSpanCount={session.totalSpanCount}
      loadingSubject={session.loadingSubject}
      subjectError={session.subjectError}
      treeHasMoreSpans={session.treeHasMoreSpans}
      loadingTreePage={session.loadingTreePage}
      treePageError={session.treePageError}
      onLoadMoreTreeSpans={session.loadMoreTreeSpans}
      onLoadConversationSpans={conversationId && !session.subject
        ? () => session.loadView('trajectory')
        : null}
      selectedSpanId={session.selectedSpanId}
      selectedSpanTraceId={session.selectedSpanTraceId}
      selectedSpan={session.selectedSpan}
      loadingSelectedSpan={session.loadingSelectedSpan}
      selectedSpanError={session.selectedSpanError}
      autoSelectRoot={true}
      onSelectSpan={selectSpan}
      {view}
      viewToggle={false}
      conversationId={session.conversationId ?? conversationId}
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
      onOpenUser={(userId) => openTraceExplorerUser(projectId, userId)}
    />
  </div>
{/if}
