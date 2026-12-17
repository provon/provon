import type { TelemetryIngestMetering } from '@provon/api/bindings/telemetry-metering';
import { IngestWorker } from '@provon/api/observability/ingest-worker';
import { writeGatewayTelemetry } from '@provon/api/gateway/telemetry-writer';
import type { BlobStore } from '@provon/observability/blob-store';
import type { IngestQueue } from '@provon/observability/ingest/queue';
import type { LogStore } from '@provon/observability/log-store';
import type { MetricStore } from '@provon/observability/metric-store';
import type { OtlpProtobufDecoders } from '@provon/observability/otlp/protobuf';
import type { TraceStore } from '@provon/observability/trace/store';
import {
  drainTraceSummaryMaterializationQueue,
  isTraceSummaryMaterializer,
  type TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';
import type { DiagnosticRuleService } from '@provon/api/diagnostics/diagnostic-rule-service';
import type { GuardrailFindingRecorder } from '@provon/api/rules/guardrail-finding-recorder';
import type { ProjectActivationStore } from '@provon/tenancy/workspace-store';
import type { ServerConfig, BackgroundRuntimeConfig } from '../config/environment.js';
import type { LibsqlGatewayTelemetryQueue } from '../platform/libsql/queues/gateway-telemetry.js';
import {
  startPeriodicTask,
  errorMessage,
  type PeriodicTaskHandle,
  type PeriodicTaskLease,
} from './scheduler/periodic-task.js';

export interface IngestWorkerDependencies {
  readonly telemetryMetering?: TelemetryIngestMetering;
  readonly ingestQueue?: IngestQueue;
  readonly traceStore: TraceStore;
  readonly logStore: LogStore;
  readonly metricStore: MetricStore;
  readonly traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  readonly projectActivationStore?: ProjectActivationStore;
  readonly protobufDecoders?: OtlpProtobufDecoders;
}

export interface TraceSummaryMaterializationDependencies {
  readonly traceStore: TraceStore;
  readonly traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  readonly diagnosticRuleService?: Pick<DiagnosticRuleService, 'enqueueAutomaticRunsForTraces'>;
  readonly guardrailFindingRecorder?: Pick<GuardrailFindingRecorder, 'recordTraces'>;
}

export interface GatewayTelemetryWorkerDependencies {
  readonly telemetryMetering?: TelemetryIngestMetering;
  readonly traceStore: TraceStore;
  readonly projectActivationStore?: ProjectActivationStore;
  readonly traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
}

export function startIngestWorkerLoop(
  dependencies: IngestWorkerDependencies,
  blobStore: BlobStore,
  config: ServerConfig,
): PeriodicTaskHandle | null {
  const ingestQueue = dependencies.ingestQueue;
  if (!ingestQueue || config.otlp.workerIntervalMs === 0) return null;
  const worker = new IngestWorker({
    telemetryMetering: dependencies.telemetryMetering,
    queue: ingestQueue,
    blobStore,
    traceStore: dependencies.traceStore,
    logStore: dependencies.logStore,
    metricStore: dependencies.metricStore,
    ...(dependencies.traceSummaryMaterializationQueue
      ? { traceSummaryMaterializationQueue: dependencies.traceSummaryMaterializationQueue }
      : {}),
    ...(dependencies.projectActivationStore
      ? { projectActivationStore: dependencies.projectActivationStore }
      : {}),
    batchSize: config.otlp.workerBatchSize,
    lockMs: config.otlp.workerLockMs,
    flushMaxRows: config.otlp.flushMaxRows,
    flushMaxBytes: config.otlp.flushMaxBytes,
    maxBatchBytes: config.otlp.maxBatchBytes,
    maxJobBytes: config.otlp.maxJobBytes,
    ...(dependencies.protobufDecoders ? { protobufDecoders: dependencies.protobufDecoders } : {}),
  });
  return startPeriodicTask({
    intervalMs: config.otlp.workerIntervalMs,
    onErrorLabel: '[ingest-worker] tick failed',
    tick: () => worker.tick(),
    // A fully claimed batch means more jobs are due; drain without the idle wait.
    continueImmediately: (result) =>
      Boolean(result) &&
      typeof result === 'object' &&
      (result as { claimed?: number }).claimed === config.otlp.workerBatchSize,
  });
}

export function startIngestCleanupLoop(
  ingestQueue: IngestQueue | undefined,
  config: ServerConfig,
  lease?: PeriodicTaskLease,
): PeriodicTaskHandle | null {
  const cleanupCompleted = (
    ingestQueue as
      | { cleanupCompleted?: (opts: { olderThanMs: number }) => Promise<number> }
      | undefined
  )?.cleanupCompleted;
  if (!cleanupCompleted || config.otlp.cleanupIntervalMs === 0) return null;
  const olderThanMs = config.otlp.cleanupOlderThanMs;
  return startPeriodicTask({
    intervalMs: config.otlp.cleanupIntervalMs,
    onErrorLabel: '[ingest-cleanup] tick failed',
    ...(lease ? { lease } : {}),
    tick: () => cleanupCompleted.call(ingestQueue, { olderThanMs }),
  });
}

export function startTraceSummaryMaterializationLoop(
  dependencies: TraceSummaryMaterializationDependencies,
  config: BackgroundRuntimeConfig['traceSummaryMaterialization'],
): PeriodicTaskHandle | null {
  const traceStore = dependencies.traceStore;
  const queue = dependencies.traceSummaryMaterializationQueue;
  if (!queue || !isTraceSummaryMaterializer(traceStore) || config.intervalMs === 0) return null;
  return startPeriodicTask({
    intervalMs: config.intervalMs,
    runImmediately: true,
    onErrorLabel: '[telemetry-summary-materialization] tick failed',
    tick: async (stopped) => {
      await drainTraceSummaryMaterializationQueue({
        queue,
        materializer: traceStore,
        batchSize: config.batchSize,
        lockMs: config.lockMs,
        stopped,
        ...(hasPostMaterializationWork(dependencies)
          ? {
              afterTraceSummariesVisible: async (projectId, traceIds) => {
                await enqueueAnalysisRuns(dependencies, projectId, traceIds);
                await recordGuardrailFindings(dependencies, projectId, traceIds);
              },
            }
          : {}),
      });
    },
  });
}

export function startGatewayTelemetryWorkerLoop(
  dependencies: GatewayTelemetryWorkerDependencies,
  queue: LibsqlGatewayTelemetryQueue | undefined,
  blobStore: BlobStore,
  config: ServerConfig,
): PeriodicTaskHandle | null {
  if (!queue || config.otlp.workerIntervalMs === 0) return null;
  return startPeriodicTask({
    intervalMs: config.otlp.workerIntervalMs,
    onErrorLabel: '[gateway-telemetry-worker] tick failed',
    tick: async () => {
      const claims = await queue.claim({
        max: config.otlp.workerBatchSize,
        lockMs: config.otlp.workerLockMs,
      });
      for (const claim of claims) {
        try {
          await writeGatewayTelemetry({
            telemetryMetering: dependencies.telemetryMetering,
            write: claim,
            traceStore: dependencies.traceStore,
            blobStore,
            ...(dependencies.projectActivationStore
              ? { projectActivationStore: dependencies.projectActivationStore }
              : {}),
            ...(dependencies.traceSummaryMaterializationQueue
              ? {
                  traceSummaryMaterializationQueue: dependencies.traceSummaryMaterializationQueue,
                }
              : {}),
          });
          await queue.ack(claim);
        } catch (error) {
          await queue.nack(claim, { error: errorMessage(error) });
        }
      }
      return claims.length;
    },
    // A full batch signals more staged gateway telemetry; keep draining.
    continueImmediately: (result) => result === config.otlp.workerBatchSize,
  });
}

function hasPostMaterializationWork(
  dependencies: TraceSummaryMaterializationDependencies,
): boolean {
  return Boolean(dependencies.diagnosticRuleService || dependencies.guardrailFindingRecorder);
}

async function enqueueAnalysisRuns(
  dependencies: TraceSummaryMaterializationDependencies,
  projectId: string,
  traceIds: readonly string[],
): Promise<void> {
  await enqueueIfConfigured(dependencies.diagnosticRuleService, projectId, traceIds);
}

async function recordGuardrailFindings(
  dependencies: TraceSummaryMaterializationDependencies,
  projectId: string,
  traceIds: readonly string[],
): Promise<void> {
  const recorder = dependencies.guardrailFindingRecorder;
  if (!recorder) return;
  try {
    await recorder.recordTraces(projectId, traceIds);
  } catch (error) {
    // Finding promotion must never block trace visibility or diagnostic enqueue.
    console.error('[guardrail-findings] recording failed', errorMessage(error));
  }
}

async function enqueueIfConfigured(
  service:
    | {
        enqueueAutomaticRunsForTraces(
          projectId: string,
          input: { traceIds: readonly string[] },
        ): Promise<unknown>;
      }
    | undefined,
  projectId: string,
  traceIds: readonly string[],
): Promise<void> {
  if (!service) return;
  await service.enqueueAutomaticRunsForTraces(projectId, { traceIds });
}
