import type { OTelSpan } from '@provon/telemetry-schema';

export const PROVON_GATEWAY_TELEMETRY_QUEUE_MESSAGE_KIND = 'gateway.telemetry.write';
export const PROVON_GATEWAY_TELEMETRY_QUEUE_MESSAGE_SCHEMA_VERSION = 2;
export const GATEWAY_TELEMETRY_STAGING_SCHEMA_VERSION = 1;
export const PROVON_GATEWAY_TELEMETRY_QUEUE_BUDGET_BYTES = 64_000;

export interface GatewayTelemetryStagedPayload {
  schemaVersion: typeof GATEWAY_TELEMETRY_STAGING_SCHEMA_VERSION;
  spans: OTelSpan[];
}

export interface GatewayTelemetryQueueMessage {
  kind: typeof PROVON_GATEWAY_TELEMETRY_QUEUE_MESSAGE_KIND;
  schemaVersion: typeof PROVON_GATEWAY_TELEMETRY_QUEUE_MESSAGE_SCHEMA_VERSION;
  origin: 'gateway' | 'internal';
  organizationId: string;
  projectId: string;
  traceId: string;
  startedAtMs: number;
  endedAtMs: number;
  staging: {
    blobKey: string;
    sizeBytes: number;
    payloadContentHash: string;
  };
  createdAtMs: number;
}

export function gatewayTelemetryQueueMessageBytes(message: GatewayTelemetryQueueMessage): number {
  return new TextEncoder().encode(JSON.stringify(message)).byteLength;
}

export function assertGatewayTelemetryQueueBudget(message: GatewayTelemetryQueueMessage): void {
  const sizeBytes = gatewayTelemetryQueueMessageBytes(message);
  if (sizeBytes > PROVON_GATEWAY_TELEMETRY_QUEUE_BUDGET_BYTES) {
    throw new Error(
      `Gateway telemetry queue message is ${sizeBytes} bytes; budget is ${PROVON_GATEWAY_TELEMETRY_QUEUE_BUDGET_BYTES} bytes`,
    );
  }
}

export function isGatewayTelemetryQueueMessage(
  value: unknown,
): value is GatewayTelemetryQueueMessage {
  if (!isRecord(value)) return false;
  const staging = value.staging;
  return (
    value.kind === PROVON_GATEWAY_TELEMETRY_QUEUE_MESSAGE_KIND &&
    value.schemaVersion === PROVON_GATEWAY_TELEMETRY_QUEUE_MESSAGE_SCHEMA_VERSION &&
    (value.origin === 'gateway' || value.origin === 'internal') &&
    typeof value.organizationId === 'string' &&
    typeof value.projectId === 'string' &&
    typeof value.traceId === 'string' &&
    typeof value.startedAtMs === 'number' &&
    typeof value.endedAtMs === 'number' &&
    isRecord(staging) &&
    typeof staging.blobKey === 'string' &&
    typeof staging.sizeBytes === 'number' &&
    typeof staging.payloadContentHash === 'string' &&
    typeof value.createdAtMs === 'number'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
