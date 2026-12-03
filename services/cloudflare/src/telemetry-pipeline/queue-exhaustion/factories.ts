import type { IngestDeadLetterJob } from '@provon/observability/ingest/queue';
import { stableBlobFingerprint } from '@provon/observability/blob-fingerprint';
import { fingerprintGatewayTelemetryStagedPayload } from '@provon/gateway/telemetry/queue-ids';
import type { CloudflareQueueBinding } from '../../platform/queues/queue-message.js';
import type { CloudflareIngestExhaustionSink } from '../../platform/queues/ingest-queue.js';
import type { GatewayTelemetryExhaustionRecord } from '../../platform/queues/gateway-telemetry-queue.js';
import type { GatewayTelemetryExhaustionSink } from '../../platform/queues/gateway-telemetry-queue.js';
import type {
  CloudflareSummaryExhaustionSink,
  CloudflareTraceSummaryMaterializationDeadLetterRecord,
} from '../../platform/queues/trace-summary-materialization-queue.js';
import { resolveR2BlobStore } from '../../platform/r2/blob-store.js';
import {
  CloudflareQueueExhaustionManifestStore,
  type QueueExhaustionManifestStore,
} from './manifest-store.js';

/**
 * Shared assembly for terminal queue failures and invalid ingest quarantine.
 *
 * The R2 manifest is the durable source of truth and is written (and blob
 * bytes verified) before any queue notification; a deployed DLQ binding then
 * sends a best-effort operator signal. A missing manifest store with no other
 * durable path fails closed so the source message redelivers.
 */
export interface ExhaustionAssemblyEnv {
  readonly PROVON_BLOB_BUCKET?: R2Bucket;
  readonly PROVON_INGEST_DLQ?: CloudflareQueueBinding<IngestDeadLetterJob>;
  readonly PROVON_GATEWAY_TELEMETRY_DLQ?: CloudflareQueueBinding<GatewayTelemetryExhaustionRecord>;
  readonly PROVON_TELEMETRY_SUMMARY_DLQ?: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationDeadLetterRecord>;
}

export function resolveExhaustionManifestStore(
  env: ExhaustionAssemblyEnv,
): QueueExhaustionManifestStore | undefined {
  const blobStore = resolveR2BlobStore(env);
  return blobStore ? new CloudflareQueueExhaustionManifestStore(blobStore) : undefined;
}

export interface IngestExhaustionContext {
  readonly maxAttempts: number;
  /** Physical Cloudflare message id; stable redelivery key independent of job id. */
  readonly messageId?: string;
}

export function buildIngestExhaustionSink(
  env: ExhaustionAssemblyEnv,
  store: QueueExhaustionManifestStore | undefined,
): CloudflareIngestExhaustionSink | undefined {
  if (!store && !env.PROVON_INGEST_DLQ) return undefined;
  return {
    async recordExhaustion(job, context: IngestExhaustionContext) {
      if (store) {
        await store.persistRecord({
          role: 'ingest',
          messageId: context.messageId ?? job.id,
          error: job.error,
          attempts: job.attempts,
          maxAttempts: context.maxAttempts,
          deadLetteredAtMs: job.deadLetteredAtMs,
          blob: {
            key: job.blobKey,
            sizeBytes: job.sizeBytes,
            payloadContentHash: job.payloadContentHash,
            verifyFingerprint: stableBlobFingerprint,
          },
          source: job,
        });
      }
      await notifyBinding(env.PROVON_INGEST_DLQ, job, 'ingest');
    },
  };
}

export function buildGatewayExhaustionSink(
  env: ExhaustionAssemblyEnv,
  store: QueueExhaustionManifestStore | undefined,
): GatewayTelemetryExhaustionSink | undefined {
  if (!store && !env.PROVON_GATEWAY_TELEMETRY_DLQ) return undefined;
  return {
    async recordExhaustion(record) {
      if (store) {
        await store.persistRecord({
          role: 'gateway-telemetry',
          messageId: record.messageId,
          error: record.error,
          attempts: record.attempts,
          maxAttempts: record.maxAttempts,
          deadLetteredAtMs: record.deadLetteredAtMs,
          blob: {
            key: record.original.staging.blobKey,
            sizeBytes: record.original.staging.sizeBytes,
            payloadContentHash: record.original.staging.payloadContentHash,
            verifyFingerprint: fingerprintGatewayTelemetryStagedPayload,
          },
          source: record.original,
        });
      }
      await notifyBinding(env.PROVON_GATEWAY_TELEMETRY_DLQ, record, 'gateway-telemetry');
    },
  };
}

export function buildSummaryExhaustionSink(
  env: ExhaustionAssemblyEnv,
  store: QueueExhaustionManifestStore | undefined,
): CloudflareSummaryExhaustionSink | undefined {
  if (!store && !env.PROVON_TELEMETRY_SUMMARY_DLQ) return undefined;
  return {
    async recordExhaustion(record) {
      if (store) {
        await store.persistRecord({
          role: 'telemetry-summary',
          messageId: record.sourceMessageId,
          error: record.error,
          attempts: record.attempts,
          maxAttempts: record.maxAttempts,
          deadLetteredAtMs: record.deadLetteredAtMs,
          source: record,
        });
      }
      await notifyBinding(env.PROVON_TELEMETRY_SUMMARY_DLQ, record, 'telemetry-summary');
    },
  };
}

/** Quarantine sink for rejected/invalid ingest claims; never auto-replayed. */
export interface InvalidIngestQuarantineSink {
  quarantineInvalidClaim(
    job: IngestDeadLetterJob,
    context: { readonly messageId: string },
  ): Promise<void>;
}

export function buildInvalidIngestQuarantineSink(
  store: QueueExhaustionManifestStore | undefined,
): InvalidIngestQuarantineSink | undefined {
  if (!store) return undefined;
  return {
    async quarantineInvalidClaim(job, context) {
      await store.persistRecord({
        role: 'invalid-ingest',
        messageId: context.messageId,
        classification: 'invalid_rejected',
        error: job.error,
        attempts: job.attempts,
        maxAttempts: job.attempts,
        deadLetteredAtMs: job.deadLetteredAtMs,
        // Quarantine evidence copies the staged bytes but does not verify them:
        // invalid or malformed bodies may intentionally fail fingerprint/size
        // checks, yet their evidence must still remain inspectable and never be
        // auto-enqueued.
        blob: {
          key: job.blobKey,
          sizeBytes: job.sizeBytes,
          payloadContentHash: job.payloadContentHash,
        },
        source: job,
      });
    },
  };
}

/**
 * Notification only: the durable manifest already exists, so a transient DLQ
 * send failure must not block acking the source message. Log and continue; the
 * manifest remains the replay entry point.
 */
async function notifyBinding<T>(
  binding: CloudflareQueueBinding<T> | undefined,
  record: T,
  role: string,
): Promise<void> {
  if (!binding) return;
  try {
    await binding.send(record);
  } catch (error) {
    console.warn('[queue-exhaustion] DLQ notification failed after manifest persist', {
      role,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
