import { fingerprintGatewayTelemetryStagedPayload } from '@provon/gateway/telemetry/queue-ids';
import { type BlobBody } from '@provon/observability/blob-store';
import { gatewayNormalizedTraceTelemetry } from '@provon/gateway/telemetry/spans';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import { commitGatewayTelemetryRecords } from '@provon/api/gateway/telemetry-commit';
import type { OTelSpan } from '@provon/telemetry-schema';
import { resolveR2BlobStore } from '../../platform/r2/blob-store.js';
import {
  GATEWAY_TELEMETRY_STAGING_SCHEMA_VERSION,
  type GatewayTelemetryQueueMessage,
  type GatewayTelemetryStagedPayload,
} from '@provon/gateway/telemetry/queue';
import type { TelemetryPipelineEnv } from '../../env.js';
import { getTelemetryPipelineRuntime, type TelemetryPipelineRuntime } from '../composition.js';

export async function writeGatewayTelemetryFromQueue(
  env: TelemetryPipelineEnv,
  message: GatewayTelemetryQueueMessage,
): Promise<void> {
  const blobStore = resolveR2BlobStore(env);
  if (!blobStore) {
    throw new Error('Gateway telemetry queue requires PROVON_BLOB_BUCKET');
  }
  const body = await blobStore.get(message.staging.blobKey);
  if (body === null) {
    throw new Error(`Gateway telemetry staging blob not found: ${message.staging.blobKey}`);
  }
  verifyStagedBody(message, body);
  const payload = parseStagedPayload(body);
  const runtime = await getTelemetryPipelineRuntime(env);
  await writeGatewayTelemetry(runtime, message, payload.spans);
  await blobStore.delete?.(message.staging.blobKey);
}

async function writeGatewayTelemetry(
  runtime: TelemetryPipelineRuntime,
  message: GatewayTelemetryQueueMessage,
  spans: OTelSpan[],
): Promise<void> {
  const normalizedTraceTelemetry = gatewayNormalizedTraceTelemetry({
    projectId: message.projectId,
    requestId: message.traceId,
    spans,
  });
  const spanWrites = normalizedTraceTelemetry.spans.map(prepareNormalizedTelemetrySpanForWrite);

  const traceStore = runtime.stores.traceStore;
  if (!traceStore) throw new Error('Gateway telemetry writer requires a trace store');
  const appendSources =
    spanWrites.length > 0
      ? [
          {
            jobId: `gateway:${message.traceId}`,
            idempotencyKey: [
              'gateway-trace:v2',
              message.organizationId,
              message.projectId,
              message.traceId,
              message.startedAtMs,
              message.endedAtMs,
            ].join(':'),
            firstRecordIndex: 0,
            recordCount: spanWrites.length,
          },
        ]
      : undefined;
  await commitGatewayTelemetryRecords({
    origin: message.origin,
    organizationId: message.organizationId,
    projectId: message.projectId,
    traceId: message.traceId,
    startedAtMs: message.startedAtMs,
    activatedAtMs: message.endedAtMs,
    preparedSpans: spanWrites,
    meteredSpans: normalizedTraceTelemetry.spans,
    traceStore,
    telemetryMetering: runtime.telemetryMetering,
    projectActivationStore: runtime.stores.projectActivationStore,
    traceSummaryMaterializationQueue: runtime.traceSummaryMaterializationQueue,
    ...(appendSources ? { appendSources } : {}),
  });
}

function verifyStagedBody(message: GatewayTelemetryQueueMessage, body: BlobBody): void {
  const sizeBytes =
    typeof body === 'string' ? new TextEncoder().encode(body).byteLength : body.byteLength;
  if (sizeBytes !== message.staging.sizeBytes) {
    throw new Error(
      `Gateway telemetry staging size mismatch: expected ${message.staging.sizeBytes}, received ${sizeBytes}`,
    );
  }
  const payloadContentHash = fingerprintGatewayTelemetryStagedPayload(body);
  if (payloadContentHash !== message.staging.payloadContentHash) {
    throw new Error('Gateway telemetry staging payload hash mismatch');
  }
}

function parseStagedPayload(body: BlobBody): GatewayTelemetryStagedPayload {
  const text = typeof body === 'string' ? body : new TextDecoder().decode(body);
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || value.schemaVersion !== GATEWAY_TELEMETRY_STAGING_SCHEMA_VERSION) {
    throw new Error('Invalid gateway telemetry staging payload');
  }
  if (!Array.isArray(value.spans) || !value.spans.every(isOtelSpan)) {
    throw new Error('Invalid gateway telemetry staging spans');
  }
  return {
    schemaVersion: GATEWAY_TELEMETRY_STAGING_SCHEMA_VERSION,
    spans: value.spans,
  };
}

function isOtelSpan(value: unknown): value is OTelSpan {
  return (
    isRecord(value) &&
    typeof value.trace_id === 'string' &&
    typeof value.span_id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.start_ms === 'number' &&
    typeof value.end_ms === 'number' &&
    isRecord(value.attributes) &&
    Array.isArray(value.events)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
