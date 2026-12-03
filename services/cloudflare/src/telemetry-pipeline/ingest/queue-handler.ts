import type {
  ClaimedIngestJob,
  IngestDeadLetterJob,
  IngestJob,
} from '@provon/observability/ingest/queue';
import { IngestWorker } from '@provon/api/observability/ingest-worker';
import type { TraceSummaryMaterializationQueue } from '@provon/observability/trace-summary/materialization';
import { resolveR2BlobStore } from '../../platform/r2/blob-store.js';
import { CloudflareIngestQueue } from '../../platform/queues/ingest-queue.js';
import type { TelemetryPipelineEnv } from '../../env.js';
import { loadWorkerConfigFromBindings } from '../../config/worker-config.js';
import { getTelemetryPipelineRuntime, type TelemetryPipelineRuntime } from '../composition.js';
import {
  buildInvalidIngestQuarantineSink,
  resolveExhaustionManifestStore,
} from '../queue-exhaustion/factories.js';
import {
  retryUnknownQueueMessages,
  selectQueueMessages,
  type CloudflareQueueMessage,
} from '../queues/batch.js';

export async function handleIngestQueue(
  batch: MessageBatch<unknown>,
  env: TelemetryPipelineEnv,
): Promise<void> {
  const ingest: CloudflareQueueMessage<IngestJob>[] = [];
  const unknown: CloudflareQueueMessage<unknown>[] = [];

  for (const message of batch.messages) {
    if (isIngestJob(message.body)) {
      ingest.push(message as CloudflareQueueMessage<IngestJob>);
    } else {
      unknown.push(message);
    }
  }

  retryUnknownQueueMessages(batch.queue, unknown);
  if (ingest.length === 0) return;

  const runtime = await getTelemetryPipelineRuntime(env);
  const config = loadWorkerConfigFromBindings(env);
  const blobStore = resolveR2BlobStore(env);
  if (!blobStore) {
    throw new Error('Ingest queue requires PROVON_BLOB_BUCKET.');
  }
  const traceSummaryMaterializationQueue = summaryMaterializationQueueForIngest(runtime);
  const ingestQueue = runtime.ingestQueue;
  if (!(ingestQueue instanceof CloudflareIngestQueue)) {
    throw new Error(
      'PROVON_INGEST_QUEUE delivered an ingest batch but the runtime did not wire CloudflareIngestQueue.',
    );
  }

  const invalidQuarantineSink = buildInvalidIngestQuarantineSink(
    resolveExhaustionManifestStore(env),
  );
  const worker = new IngestWorker({
    telemetryMetering: runtime.telemetryMetering,
    queue: ingestQueue.consumer(selectQueueMessages(batch, ingest)),
    blobStore,
    ...(invalidQuarantineSink
      ? {
          onInvalidClaim: (claim, reason, nowMs) =>
            quarantineInvalidClaim(invalidQuarantineSink, claim, reason, nowMs),
        }
      : {}),
    ...(runtime.stores.traceStore ? { traceStore: runtime.stores.traceStore } : {}),
    ...(runtime.stores.logStore ? { logStore: runtime.stores.logStore } : {}),
    ...(runtime.stores.metricStore ? { metricStore: runtime.stores.metricStore } : {}),
    ...(traceSummaryMaterializationQueue ? { traceSummaryMaterializationQueue } : {}),
    ...(runtime.stores.projectActivationStore
      ? { projectActivationStore: runtime.stores.projectActivationStore }
      : {}),
    ...(runtime.otlpProtobufDecoders ? { protobufDecoders: runtime.otlpProtobufDecoders } : {}),
    batchSize: config.otlp.workerBatchSize,
    lockMs: config.otlp.workerLockMs,
    flushMaxRows: config.otlp.flushMaxRows,
    flushMaxBytes: config.otlp.flushMaxBytes,
    maxBatchBytes: config.otlp.maxBatchBytes,
    maxJobBytes: config.otlp.maxJobBytes,
  });
  await worker.tick();
}

async function quarantineInvalidClaim(
  sink: NonNullable<ReturnType<typeof buildInvalidIngestQuarantineSink>>,
  claim: ClaimedIngestJob,
  reason: string,
  nowMs: number,
): Promise<void> {
  const receipt = claim.receipt as { readonly id?: string } | undefined;
  const deadLetter: IngestDeadLetterJob = {
    id: claim.id,
    organizationId: claim.organizationId,
    projectId: claim.projectId,
    signal: claim.signal,
    payloadFormat: claim.payloadFormat,
    contentType: claim.contentType,
    ...(claim.contentEncoding ? { contentEncoding: claim.contentEncoding } : {}),
    blobKey: claim.blobKey,
    payloadContentHash: claim.payloadContentHash,
    idempotencyKey: claim.idempotencyKey,
    sizeBytes: claim.sizeBytes,
    createdAtMs: claim.createdAtMs,
    error: reason,
    attempts: claim.attempts,
    deadLetteredAtMs: nowMs,
  };
  await sink.quarantineInvalidClaim(deadLetter, {
    messageId: receipt?.id ?? claim.id,
  });
}

function summaryMaterializationQueueForIngest(
  runtime: TelemetryPipelineRuntime,
): TraceSummaryMaterializationQueue | undefined {
  if (runtime.traceSummaryMaterialization && !runtime.traceSummaryMaterializationQueue) {
    throw new Error(
      'Telemetry summary materialization is configured but no materialization queue is wired.',
    );
  }
  return runtime.traceSummaryMaterializationQueue;
}

function isIngestJob(value: unknown): value is IngestJob {
  if (!value || typeof value !== 'object') return false;
  const maybe = value as Partial<IngestJob>;
  return (
    typeof maybe.id === 'string' &&
    (maybe.signal === 'traces' || maybe.signal === 'logs' || maybe.signal === 'metrics') &&
    (maybe.payloadFormat === 'otlp_http_json_v1' ||
      maybe.payloadFormat === 'otlp_http_protobuf_v1') &&
    typeof maybe.contentType === 'string' &&
    typeof maybe.blobKey === 'string' &&
    typeof maybe.payloadContentHash === 'string' &&
    typeof maybe.idempotencyKey === 'string' &&
    typeof maybe.sizeBytes === 'number' &&
    typeof maybe.createdAtMs === 'number' &&
    typeof maybe.organizationId === 'string' &&
    typeof maybe.projectId === 'string'
  );
}
