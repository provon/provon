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
  import { isTerminalAgentTaskRunStatus } from './task-view';

  /** Poll while telemetry for the run may still be arriving (ingest and post-exit hook uploads). */
  const RESOLVE_RETRY_MS = 3_000;
  const MAX_AUTO_RESOLVE_ATTEMPTS = 10;

  let {
    projectId,
    run,
    view,
  }: {
    projectId: string;
    run: AgentTaskRun | null;
    view: 'trajectory' | 'tree';
  } = $props();

  const session = createTraceDetailSession(() => apiClient.withProject(projectId));
  let providerCatalog = $state<GatewayProviderCatalog>(EMPTY_GATEWAY_PROVIDER_CATALOG);
  let retrying = $state(false);
  let retryNonce = $state(0);

  const taskId = $derived(run?.task_id ?? null);
  const runId = $derived(run?.id ?? null);
  const runActive = $derived(run !== null && !isTerminalAgentTaskRunStatus(run.status));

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
    const currentTaskId = taskId;
    const currentRunId = runId;
    const currentRunActive = runActive;
    void retryNonce;
    if (!currentTaskId || !currentRunId) {
      untrack(() => session.close());
      retrying = false;
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    retrying = true;
    untrack(() => session.close());

    const tick = async () => {
      if (cancelled) return;
      attempts += 1;
      await untrack(() =>
        session.openTaskRun({ taskId: currentTaskId, runId: currentRunId }),
      );
      if (cancelled) return;
      if (untrack(() => Boolean(session.subject) || Boolean(session.subjectError))) {
        retrying = false;
        return;
      }
      // Keep waiting while the run is still active; after it finishes, allow a
      // bounded number of retries for late post-exit telemetry uploads.
      if (currentRunActive || attempts < MAX_AUTO_RESOLVE_ATTEMPTS) {
        timer = setTimeout(() => void tick(), RESOLVE_RETRY_MS);
      } else {
        retrying = false;
      }
    };
    void tick();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      untrack(() => session.close());
    };
  });

  onDestroy(() => session.close());

  async function handleLoadPrev(): Promise<void> {
    if (!session.trajectoryPrevCursor || session.trajectoryLoadingPrev) return;
    await session.loadTrajectoryPage(session.trajectoryPrevCursor, 'prev');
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
    if (currentIndex <= 0) return;
    const previousStep = steps[currentIndex - 1];
    if (previousStep) selectSpan(previousStep.model_call.span_id, previousStep.model_call.trace_id);
  }

  function goToNextStep(): void {
    const steps = flattenTrajectorySteps(session.turns);
    if (steps.length === 0) return;
    const currentIndex = selectedStepIndex();
    if (currentIndex === -1 || currentIndex >= steps.length - 1) return;
    const nextStep = steps[currentIndex + 1];
    if (nextStep) selectSpan(nextStep.model_call.span_id, nextStep.model_call.trace_id);
  }
</script>

{#if !run}
  <div class="flex h-full min-h-0 items-center justify-center p-8 text-center">
    <p class="m-0 text-label text-muted-foreground">Select a run to inspect its telemetry.</p>
  </div>
{:else if !session.subject && (session.loadingSubject || retrying)}
  <div class="flex h-full min-h-0 items-center justify-center gap-2 text-label text-muted-foreground" role="status">
    <Spinner class="size-4" />
    <span>{runActive ? 'Waiting for run telemetry…' : 'Loading run trace…'}</span>
  </div>
{:else if session.subjectError && !session.subject}
  <div class="flex h-full min-h-0 items-center justify-center p-8 text-center">
    <div class="flex max-w-sm flex-col items-center gap-3">
      <p class="m-0 text-title font-medium text-foreground">Could not load this run trace</p>
      <p class="m-0 text-label leading-copy text-muted-foreground">{session.subjectError}</p>
      <Button variant="outline" size="sm" onclick={() => (retryNonce += 1)}>Try again</Button>
    </div>
  </div>
{:else if !session.subject}
  <div class="flex h-full min-h-0 items-center justify-center p-8 text-center">
    <div class="flex max-w-sm flex-col items-center gap-3">
      <div>
        <p class="m-0 text-title font-medium text-foreground">No trace recorded for this run</p>
        <p class="m-0 mt-1.5 text-label leading-copy text-muted-foreground">
          Provon links run telemetry by task-run attribution on spans. No spans for this run are in
          the project warehouse — the agent may not have reported telemetry for this project, or its
          telemetry may have passed the data retention window.
        </p>
      </div>
      <Button variant="outline" size="sm" onclick={() => (retryNonce += 1)}>Check again</Button>
    </div>
  </div>
{:else}
  <div class="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-card">
    <div class="min-h-0 flex-1 overflow-hidden">
      <TraceDetailView
        trace={session.trace}
        traceId={session.trace?.traceId ?? null}
        spanSummaries={session.spanSummaries}
        totalSpanCount={session.totalSpanCount}
        loadingSubject={session.loadingSubject}
        subjectError={session.subjectError}
        treeHasMoreSpans={false}
        loadingTreePage={false}
        treePageError={null}
        onLoadMoreTreeSpans={null}
        onLoadConversationSpans={null}
        selectedSpanId={session.selectedSpanId}
        selectedSpanTraceId={session.selectedSpanTraceId}
        selectedSpan={session.selectedSpan}
        loadingSelectedSpan={session.loadingSelectedSpan}
        selectedSpanError={session.selectedSpanError}
        autoSelectRoot={true}
        onSelectSpan={selectSpan}
        {view}
        viewToggle={false}
        conversationId={session.conversationId}
        trajectoryTurns={session.turns}
        trajectoryLoading={session.trajectoryLoading}
        trajectoryError={session.trajectoryError}
        trajectoryHasPrev={false}
        trajectoryHasNext={false}
        trajectoryLoadingPrev={session.trajectoryLoadingPrev}
        trajectoryLoadingNext={session.trajectoryLoadingNext}
        trajectoryPrevError={session.trajectoryPrevError}
        trajectoryNextError={session.trajectoryNextError}
        onTrajectoryLoadPrev={handleLoadPrev}
        onTrajectoryLoadNext={handleLoadNext}
        onPrevStep={goToPrevStep}
        onNextStep={goToNextStep}
        resolveStepContent={(traceId, spanId) => session.stepContent(traceId, spanId)}
        isStepContentLoading={session.isContentLoading}
        onEnsureStepContent={session.ensureStepContent}
        trajectoryContentError={session.contentError}
        onRetryStepContent={session.retryFailedContent}
        {providerCatalog}
        onOpenUser={(userId) => openTraceExplorerUser(projectId, userId)}
      />
    </div>
  </div>
{/if}
