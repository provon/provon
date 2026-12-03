/**
 * OTLP/HTTP → OTelSpan projection.
 *
 * Accepts OTLP JSON-shaped objects. Runtime entrypoints that accept
 * `application/x-protobuf` own binary deserialization and pass the decoded
 * OTLP envelope into this projection layer.
 *
 * We don't re-import OTel's internal types. We narrow OTLP's rich envelope
 * into our flat `OTelSpan` projection (see @provon/telemetry-schema for the
 * normalized schema rationale). OTLP UnixNano values are converted to safe Unix
 * milliseconds at the ingestion boundary.
 *
 * gRPC is *not* supported (Workers can't serve gRPC — see Spec L1 §5).
 */
import {
  type AttributeValue,
  type OTelSpan,
  type SpanKind,
  type SpanStatusCode,
} from '@provon/telemetry-schema';
import { normalizeTelemetrySpan } from '../telemetry-normalizer.js';
import { otlpKvsToAttributeRecord, type OtlpKv } from './attributes.js';

/** Output of decoding one OTLP/HTTP request. */
export interface DecodedOtlp {
  spans: OTelSpan[];
  /** Spans that failed individual validation; ingress still accepts the rest. */
  rejected: Array<{ index: number; reason: string }>;
}

export type DecodedOtlpSpanEntry =
  | { index: number; record: OTelSpan }
  | { index: number; reason: string };

interface OtlpJsonScopeSpans {
  scope?: { name?: string };
  instrumentationLibrary?: { name?: string };
  spans?: OtlpJsonSpan[];
}

interface OtlpJsonRoot {
  resourceSpans?: Array<{
    resource?: { attributes?: OtlpKv[] };
    scopeSpans?: OtlpJsonScopeSpans[];
    // pre-0.6.0 OTLP proto used `instrumentationLibrarySpans`.
    instrumentationLibrarySpans?: OtlpJsonScopeSpans[];
  }>;
}

interface OtlpJsonSpan {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  kind?: number | string;
  startTimeUnixNano?: string | number;
  endTimeUnixNano?: string | number;
  status?: { code?: number | string; message?: string };
  attributes?: OtlpKv[];
  events?: Array<{
    name?: string;
    timeUnixNano?: string | number;
    attributes?: OtlpKv[];
  }>;
}

const KIND_MAP: Record<number, SpanKind> = {
  0: 'UNSPECIFIED',
  1: 'INTERNAL',
  2: 'SERVER',
  3: 'CLIENT',
  4: 'PRODUCER',
  5: 'CONSUMER',
};
const STATUS_MAP: Record<number, SpanStatusCode> = { 0: 'UNSET', 1: 'OK', 2: 'ERROR' };
const SPAN_KINDS = new Set<SpanKind>([
  'UNSPECIFIED',
  'INTERNAL',
  'SERVER',
  'CLIENT',
  'PRODUCER',
  'CONSUMER',
]);
const STATUS_CODES = new Set<SpanStatusCode>(['UNSET', 'OK', 'ERROR']);
export function decodeOtlpJson(raw: unknown): DecodedOtlp {
  const spans: OTelSpan[] = [];
  const rejected: Array<{ index: number; reason: string }> = [];
  for (const entry of iterateOtlpJson(raw)) {
    if ('record' in entry) spans.push(entry.record);
    else rejected.push(entry);
  }
  return { spans, rejected };
}

/**
 * Lazily projects one decoded OTLP envelope. The transport envelope itself may
 * already be materialized by JSON/protobuf parsing, but normalized spans are
 * produced one at a time so ingest workers can flush without retaining another
 * full record array.
 */
export function* iterateOtlpJson(raw: unknown): Generator<DecodedOtlpSpanEntry> {
  if (!raw || typeof raw !== 'object') {
    yield { index: -1, reason: 'not an object' };
    return;
  }
  const root = raw as OtlpJsonRoot;
  let i = 0;
  for (const rs of root.resourceSpans ?? []) {
    const resourceAttributes = otlpKvsToAttributeRecord(rs.resource?.attributes);
    for (const buckets of [rs.scopeSpans, rs.instrumentationLibrarySpans]) {
      for (const ss of buckets ?? []) {
        const scopeName = ss.scope?.name ?? ss.instrumentationLibrary?.name ?? null;
        for (const span of ss.spans ?? []) {
          try {
            const projected = projectJsonSpan(span, resourceAttributes, scopeName);
            yield typeof projected === 'string'
              ? { index: i, reason: projected }
              : { index: i, record: projected };
          } catch (error) {
            yield { index: i, reason: error instanceof Error ? error.message : String(error) };
          }
          i += 1;
        }
      }
    }
  }
}

function projectJsonSpan(
  s: OtlpJsonSpan,
  resourceAttributes: Record<string, AttributeValue>,
  scopeName: string | null,
): OTelSpan | string {
  const kind = spanKind(s.kind);
  const status = spanStatus(s.status?.code);
  const attributes = otlpKvsToAttributeRecord(s.attributes);
  const traceId = normaliseRequiredId(s.traceId ?? '');
  if (traceId === null) return 'empty trace_id/span_id';
  const spanId = normaliseRequiredId(s.spanId ?? '');
  if (spanId === null) return 'empty trace_id/span_id';
  const startMs = unixNanoToMillis(s.startTimeUnixNano);
  if (typeof startMs === 'string') return startMs;
  const endMs = unixNanoToMillis(s.endTimeUnixNano);
  if (typeof endMs === 'string') return endMs;
  const events = projectSpanEvents(s.events);
  if (typeof events === 'string') return events;

  return normalizeTelemetrySpan({
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: s.parentSpanId ? normaliseRequiredId(s.parentSpanId) : null,
    name: s.name ?? '',
    kind,
    start_ms: startMs,
    end_ms: endMs,
    status,
    attributes,
    resource_attributes: resourceAttributes,
    scope_name: scopeName,
    events,
  });
}

function projectSpanEvents(events: OtlpJsonSpan['events']): OTelSpan['events'] | string {
  if (!events || events.length === 0) return [];
  const projected: OTelSpan['events'] = new Array(events.length);
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]!;
    const timeMs = unixNanoToMillis(event.timeUnixNano);
    if (typeof timeMs === 'string') return timeMs;
    projected[i] = {
      name: event.name ?? '',
      time_ms: timeMs,
      attributes: otlpKvsToAttributeRecord(event.attributes),
    };
  }
  return projected;
}

/**
 * OTLP uses `fixed64` for nanos, encoded as a string in JSON. Real epoch
 * nanos exceed JS's safe integer range, so we convert with BigInt at the
 * ingestion boundary and keep only safe Unix milliseconds internally.
 */
function unixNanoToMillis(v: string | number | undefined): number | string {
  if (v === undefined || v === null) return 0;
  let nanos: bigint;
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0 || !Number.isInteger(v)) {
      return `invalid unix_nano "${v}"`;
    }
    nanos = BigInt(v);
  } else {
    if (!/^\d+$/.test(v)) {
      return `invalid unix_nano "${v}"`;
    }
    nanos = BigInt(v);
  }
  const millis = Number(nanos / 1_000_000n);
  if (!Number.isSafeInteger(millis)) {
    return `unix_millis out of safe integer range "${millis}"`;
  }
  return millis;
}

/**
 * Trace/span IDs arrive as hex strings (JSON transport) or base64 (some
 * older exporters). We pass-through: downstream consumers just use them as
 * opaque strings.
 */
function normaliseRequiredId(v: string): string | null {
  return v ? v : null;
}

function spanKind(value: number | string | undefined): SpanKind {
  if (typeof value === 'number') return KIND_MAP[value] ?? 'INTERNAL';
  return SPAN_KINDS.has(value as SpanKind) ? (value as SpanKind) : 'INTERNAL';
}

function spanStatus(value: number | string | undefined): SpanStatusCode {
  if (typeof value === 'number') return STATUS_MAP[value] ?? 'UNSET';
  return STATUS_CODES.has(value as SpanStatusCode) ? (value as SpanStatusCode) : 'UNSET';
}
