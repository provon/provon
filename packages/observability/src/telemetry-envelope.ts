import type { OTelSpan } from '@provon/telemetry-schema';
import { hash, stableSpanRowId, stableStringify } from './telemetry-identity.js';

export const TELEMETRY_ENVELOPE_SCHEMA_VERSION = 'provon.telemetry.envelope.v1';
export const NORMALIZED_TRACE_PAYLOAD_SCHEMA_VERSION = 'provon.normalized.span.v1';

export type TelemetryEnvelopeSchemaVersion = typeof TELEMETRY_ENVELOPE_SCHEMA_VERSION;
export type TelemetryEventId = `telemetry:${string}`;

export interface TelemetryPayloadDescriptor {
  readonly ref: {
    readonly type: 'inline';
    readonly sha256?: string;
    readonly sizeBytes?: number;
  };
  readonly schemaVersion: typeof NORMALIZED_TRACE_PAYLOAD_SCHEMA_VERSION;
  readonly source: {
    readonly type: 'gateway';
    readonly requestId?: string;
    readonly attemptId?: string;
  };
}

export interface NormalizedTelemetryEnvelope {
  readonly schemaVersion: TelemetryEnvelopeSchemaVersion;
  readonly layer: 'normalized';
  readonly projectId: string;
  readonly signal: 'traces';
  readonly eventId: TelemetryEventId;
  readonly observedTimeMs: number;
  readonly payload: TelemetryPayloadDescriptor;
  readonly record: OTelSpan;
}

export interface CreateNormalizedTelemetryEnvelopeOptions {
  readonly projectId: string;
  readonly record: OTelSpan;
  readonly payload: TelemetryPayloadDescriptor;
  readonly sourceOrdinal?: number;
}

export function createNormalizedTelemetryEnvelope(
  opts: CreateNormalizedTelemetryEnvelopeOptions,
): NormalizedTelemetryEnvelope {
  const observedTimeMs = opts.record.start_ms;
  return {
    schemaVersion: TELEMETRY_ENVELOPE_SCHEMA_VERSION,
    layer: 'normalized',
    projectId: opts.projectId,
    signal: 'traces',
    eventId: telemetryEventId({
      projectId: opts.projectId,
      observedTimeMs,
      payload: opts.payload,
      record: opts.record,
      sourceOrdinal: opts.sourceOrdinal,
    }),
    observedTimeMs,
    payload: opts.payload,
    record: opts.record,
  };
}

function telemetryEventId(input: {
  projectId: string;
  observedTimeMs: number;
  payload: TelemetryPayloadDescriptor;
  record: OTelSpan;
  sourceOrdinal?: number;
}): TelemetryEventId {
  return `telemetry:${hash(
    stableStringify({
      projectId: input.projectId,
      layer: 'normalized',
      signal: 'traces',
      observedTimeMs: input.observedTimeMs,
      payload: input.payload,
      recordIdentity: {
        rowId: stableSpanRowId(input.record),
        traceId: input.record.trace_id,
        spanId: input.record.span_id,
      },
      sourceOrdinal: input.sourceOrdinal ?? null,
    }),
  )}`;
}
