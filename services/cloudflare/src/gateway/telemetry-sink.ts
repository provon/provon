import type {
  GatewayTelemetrySink,
  GatewayTelemetrySinkWrite,
} from '@provon/api/gateway/telemetry-sink';
import { blobDatePath, encodePathPart } from '@provon/observability/blob-keys';

/**
 * Staging key for gateway-produced telemetry awaiting ingestion. Lives here
 * rather than in core because this is the only producer that writes it.
 */
function gatewayTelemetryStagingBlobKey(input: {
  projectId: string;
  timeMs: number;
  traceId: string;
}): string {
  return `gateway-telemetry-staging/projects/${encodePathPart(input.projectId)}/${blobDatePath(
    input.timeMs,
  )}/${encodePathPart(input.traceId)}.json`;
}
import { jsonBlobBody } from '@provon/observability/blob-body';
import { type BlobStore } from '@provon/observability/blob-store';
import { gatewayTraceSpanInputs } from '@provon/gateway/telemetry/spans';
import { TraceAttachmentExternalizer } from '@provon/observability/trace/attachments';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import type { OTelSpan, OTelSpanInput } from '@provon/telemetry-schema';
import type { CloudflareQueueBinding } from '../platform/queues/queue-message.js';
import {
  GATEWAY_TELEMETRY_STAGING_SCHEMA_VERSION,
  PROVON_GATEWAY_TELEMETRY_QUEUE_MESSAGE_KIND,
  PROVON_GATEWAY_TELEMETRY_QUEUE_MESSAGE_SCHEMA_VERSION,
  assertGatewayTelemetryQueueBudget,
  type GatewayTelemetryStagedPayload,
  type GatewayTelemetryQueueMessage,
} from '@provon/gateway/telemetry/queue';

type GatewayTelemetryQueueBinding = CloudflareQueueBinding<GatewayTelemetryQueueMessage>;

export function createWorkerGatewayTelemetryQueueSink(
  binding: GatewayTelemetryQueueBinding,
  blobStore: BlobStore,
  now: () => number = Date.now,
): GatewayTelemetrySink {
  return {
    async write(input: GatewayTelemetrySinkWrite): Promise<void> {
      const projectId = input.telemetry.request.project;
      const spans = await externalizeGatewaySpans(input, blobStore);
      const stagedPayload = jsonBlobBody({
        schemaVersion: GATEWAY_TELEMETRY_STAGING_SCHEMA_VERSION,
        spans,
      } satisfies GatewayTelemetryStagedPayload);
      const staged = await blobStore.put({
        key: gatewayTelemetryStagingBlobKey({
          projectId,
          timeMs: input.telemetry.startedAtMs,
          traceId: input.telemetry.request.traceId,
        }),
        body: stagedPayload,
      });
      const message: GatewayTelemetryQueueMessage = {
        kind: PROVON_GATEWAY_TELEMETRY_QUEUE_MESSAGE_KIND,
        schemaVersion: PROVON_GATEWAY_TELEMETRY_QUEUE_MESSAGE_SCHEMA_VERSION,
        origin: input.origin,
        organizationId: input.organizationId,
        projectId,
        traceId: input.telemetry.request.traceId,
        startedAtMs: input.telemetry.startedAtMs,
        endedAtMs: input.telemetry.endedAtMs,
        staging: {
          blobKey: staged.key,
          sizeBytes: staged.sizeBytes,
          payloadContentHash: staged.contentHash,
        },
        createdAtMs: now(),
      };
      try {
        assertGatewayTelemetryQueueBudget(message);
        await binding.send(message);
      } catch (error) {
        await blobStore.delete?.(staged.key).catch(() => undefined);
        throw error;
      }
    },
  };
}

async function externalizeGatewaySpans(
  input: GatewayTelemetrySinkWrite,
  blobStore: BlobStore,
): Promise<OTelSpan[]> {
  const spans = [
    ...gatewayTraceSpanInputs(input.telemetry, input.attemptSpans),
    ...(input.extraSpans ?? []),
  ];
  const externalizer = new TraceAttachmentExternalizer({ blobStore });
  try {
    return await Promise.all(
      spans.map(async (span) =>
        normalizeTelemetrySpan(
          (await externalizer.externalizeSpan(
            input.telemetry.request.project,
            span,
          )) as OTelSpanInput,
        ),
      ),
    );
  } catch (error) {
    console.error('[gateway-telemetry] attachment externalization failed; omitting bodies', error);
    const sanitizer = new TraceAttachmentExternalizer({});
    return Promise.all(
      spans.map(async (span) =>
        normalizeTelemetrySpan(
          (await sanitizer.externalizeSpan(input.telemetry.request.project, span)) as OTelSpanInput,
        ),
      ),
    );
  }
}

export type { GatewayTelemetryQueueMessage, GatewayTelemetryStagedPayload };
export {
  PROVON_GATEWAY_TELEMETRY_QUEUE_BUDGET_BYTES,
  gatewayTelemetryQueueMessageBytes,
  isGatewayTelemetryQueueMessage,
} from '@provon/gateway/telemetry/queue';
