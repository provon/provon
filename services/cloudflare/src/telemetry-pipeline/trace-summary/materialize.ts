import {
  drainTraceSummaryMaterializationQueue as drainTraceStoreSummaryMaterializationQueue,
  isTraceSummaryMaterializer,
  type TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';
import { drainAppendOnlyTraceSummaryMaterializationQueue } from '@provon/telemetry-store/traces/append-only-trace-summary-materialization';
import type { TelemetryPipelineRuntime } from '../composition.js';

export interface TraceSummaryMaterializationDrainBindings {
  PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_BATCH_SIZE?: string;
  PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_LOCK_MS?: string;
}

export async function drainTraceSummaryMaterialization(
  env: TraceSummaryMaterializationDrainBindings,
  runtime: TelemetryPipelineRuntime,
  queueOverride?: TraceSummaryMaterializationQueue,
): Promise<void> {
  const queue = queueOverride ?? runtime.traceSummaryMaterializationQueue;
  if (!queue) return;
  const batchSize = positiveInteger(env.PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_BATCH_SIZE, 1_000);
  const lockMs = positiveInteger(env.PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_LOCK_MS, 60_000);
  const afterTraceSummariesVisible =
    runtime.diagnosticRuleEnqueuer || runtime.guardrailFindingRecorder
      ? async (projectId: string, traceIds: readonly string[]) => {
          await enqueueDiagnosticRuleRuns(runtime, projectId, traceIds);
          await recordGuardrailFindings(runtime, projectId, traceIds);
        }
      : undefined;
  if (runtime.traceSummaryMaterialization) {
    const result = await drainAppendOnlyTraceSummaryMaterializationQueue({
      queue,
      materialization: runtime.traceSummaryMaterialization,
      batchSize,
      lockMs,
      onError: (failure) => {
        console.warn('[telemetry-summary-materialization] materialization failed', failure);
      },
      ...(afterTraceSummariesVisible ? { afterTraceSummariesVisible } : {}),
    });
    logTraceSummaryMaterializationResult('worker-projection', result);
    return;
  }
  const traceStore = runtime.stores.traceStore;
  if (!isTraceSummaryMaterializer(traceStore)) return;
  const result = await drainTraceStoreSummaryMaterializationQueue({
    queue,
    materializer: traceStore,
    batchSize,
    lockMs,
    ...(afterTraceSummariesVisible ? { afterTraceSummariesVisible } : {}),
  });
  logTraceSummaryMaterializationResult('trace-store', result);
}

async function enqueueDiagnosticRuleRuns(
  runtime: TelemetryPipelineRuntime,
  projectId: string,
  traceIds: readonly string[],
): Promise<void> {
  const ruleService = runtime.diagnosticRuleEnqueuer;
  if (!ruleService) return;
  try {
    await ruleService.enqueueAutomaticRunsForTraces(projectId, { traceIds });
  } catch (error) {
    console.error('[diagnostic-rules] run enqueue failed', error);
  }
}

async function recordGuardrailFindings(
  runtime: TelemetryPipelineRuntime,
  projectId: string,
  traceIds: readonly string[],
): Promise<void> {
  const recorder = runtime.guardrailFindingRecorder;
  if (!recorder) return;
  try {
    await recorder.recordTraces(projectId, traceIds);
  } catch (error) {
    console.error('[guardrail-findings] recording failed', error);
  }
}

function logTraceSummaryMaterializationResult(
  executor: 'trace-store' | 'worker-projection',
  result: { claimed: number; succeeded: number; failed: number },
): void {
  if (result.claimed === 0 && result.failed === 0) return;
  console.info('[telemetry-summary-materialization] drain completed', {
    executor,
    claimed: result.claimed,
    succeeded: result.succeeded,
    failed: result.failed,
  });
}

function positiveInteger(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
