/**
 * OTLP/HTTP logs + metrics projection.
 *
 * Mirrors the trace decoder style: accept OTLP JSON-shaped objects and narrow
 * them into Provon's runtime schemas while preserving raw attributes for future
 * semantic-convention re-projection.
 */
import {
  type AttributeValue,
  toJsonValue,
  type JsonValue,
  type OTelLogRecord,
  type OTelMetricPoint,
  type OTelMetricPointInput,
  type OTelUInt64,
} from '@provon/telemetry-schema';
import { normalizeTelemetryLog, normalizeTelemetryMetric } from '../telemetry-normalizer.js';
import {
  otlpAnyValueToAttributeValue,
  otlpKvsToAttributeRecord,
  type OtlpAnyValue,
  type OtlpKv,
} from './attributes.js';

export type DecodedOtlpLogEntry =
  | { index: number; record: OTelLogRecord }
  | { index: number; reason: string };

export type DecodedOtlpMetricEntry =
  | { index: number; record: OTelMetricPoint }
  | { index: number; reason: string };

interface OtlpJsonLogScopeBucket {
  scope?: { name?: string };
  instrumentationLibrary?: { name?: string };
  logRecords?: OtlpJsonLogRecord[];
}

interface OtlpJsonLogsRoot {
  resourceLogs?: Array<{
    resource?: { attributes?: OtlpKv[] };
    scopeLogs?: OtlpJsonLogScopeBucket[];
    instrumentationLibraryLogs?: OtlpJsonLogScopeBucket[];
  }>;
}

interface OtlpJsonLogRecord {
  timeUnixNano?: string | number;
  observedTimeUnixNano?: string | number;
  severityText?: string;
  body?: OtlpAnyValue;
  attributes?: OtlpKv[];
  traceId?: string;
  spanId?: string;
  eventName?: string;
}

interface OtlpJsonMetricScopeBucket {
  scope?: { name?: string };
  instrumentationLibrary?: { name?: string };
  metrics?: OtlpJsonMetric[];
}

interface OtlpJsonMetricsRoot {
  resourceMetrics?: Array<{
    resource?: { attributes?: OtlpKv[] };
    scopeMetrics?: OtlpJsonMetricScopeBucket[];
    instrumentationLibraryMetrics?: OtlpJsonMetricScopeBucket[];
  }>;
}

interface OtlpJsonMetric {
  name?: string;
  description?: string;
  unit?: string;
  gauge?: { dataPoints?: OtlpNumberDataPoint[] };
  sum?: {
    dataPoints?: OtlpNumberDataPoint[];
    aggregationTemporality?: number | string;
    isMonotonic?: boolean;
  };
  histogram?: { dataPoints?: OtlpHistogramDataPoint[]; aggregationTemporality?: number | string };
  exponentialHistogram?: {
    dataPoints?: OtlpExponentialHistogramDataPoint[];
    aggregationTemporality?: number | string;
  };
  summary?: { dataPoints?: OtlpSummaryDataPoint[] };
}

interface OtlpNumberDataPoint {
  attributes?: OtlpKv[];
  startTimeUnixNano?: string | number;
  timeUnixNano?: string | number;
  asDouble?: number;
  asInt?: string | number;
  exemplars?: unknown[];
}

interface OtlpHistogramDataPoint {
  attributes?: OtlpKv[];
  startTimeUnixNano?: string | number;
  timeUnixNano?: string | number;
  count?: string | number;
  sum?: number;
  min?: number;
  max?: number;
  bucketCounts?: Array<string | number>;
  explicitBounds?: number[];
  exemplars?: unknown[];
}

interface OtlpExponentialHistogramDataPoint {
  attributes?: OtlpKv[];
  startTimeUnixNano?: string | number;
  timeUnixNano?: string | number;
  count?: string | number;
  sum?: number;
  min?: number;
  max?: number;
  scale?: number;
  zeroCount?: string | number;
  zeroThreshold?: number;
  positive?: { offset?: number; bucketCounts?: Array<string | number> };
  negative?: { offset?: number; bucketCounts?: Array<string | number> };
  exemplars?: unknown[];
}

interface OtlpSummaryDataPoint {
  attributes?: OtlpKv[];
  startTimeUnixNano?: string | number;
  timeUnixNano?: string | number;
  count?: string | number;
  sum?: number;
  quantileValues?: Array<{ quantile?: number; value?: number }>;
}

export function* iterateOtlpLogsJson(raw: unknown): Generator<DecodedOtlpLogEntry> {
  if (!raw || typeof raw !== 'object') {
    yield { index: -1, reason: 'not an object' };
    return;
  }
  const root = raw as OtlpJsonLogsRoot;
  let i = 0;

  for (const rl of root.resourceLogs ?? []) {
    const resourceAttributes = otlpKvsToAttributeRecord(rl.resource?.attributes);
    for (const buckets of [rl.scopeLogs, rl.instrumentationLibraryLogs]) {
      for (const sl of buckets ?? []) {
        const scopeName = sl.scope?.name ?? sl.instrumentationLibrary?.name ?? null;
        for (const record of sl.logRecords ?? []) {
          try {
            yield { index: i, record: projectJsonLogRecord(record, resourceAttributes, scopeName) };
          } catch (err) {
            yield { index: i, reason: err instanceof Error ? err.message : String(err) };
          }
          i += 1;
        }
      }
    }
  }
}

function projectJsonLogRecord(
  record: OtlpJsonLogRecord,
  resourceAttributes: Record<string, AttributeValue>,
  scopeName: string | null,
): OTelLogRecord {
  const attributes = otlpKvsToAttributeRecord(record.attributes);
  const body = anyValueToJsonOrNull(record.body);
  const eventName = eventNameFrom(record, attributes, body);
  return normalizeTelemetryLog({
    trace_id: record.traceId ? normaliseId(record.traceId) : null,
    span_id: record.spanId ? normaliseId(record.spanId) : null,
    time_ms: unixNanoToMillis(record.timeUnixNano),
    observed_time_ms:
      record.observedTimeUnixNano == null ? null : unixNanoToMillis(record.observedTimeUnixNano),
    severity_text: record.severityText ?? null,
    body,
    attributes,
    resource_attributes: resourceAttributes,
    scope_name: scopeName,
    event_name: eventName,
  });
}

export function* iterateOtlpMetricsJson(raw: unknown): Generator<DecodedOtlpMetricEntry> {
  if (!raw || typeof raw !== 'object') {
    yield { index: -1, reason: 'not an object' };
    return;
  }
  const root = raw as OtlpJsonMetricsRoot;
  let i = 0;

  for (const rm of root.resourceMetrics ?? []) {
    const resourceAttributes = otlpKvsToAttributeRecord(rm.resource?.attributes);
    for (const buckets of [rm.scopeMetrics, rm.instrumentationLibraryMetrics]) {
      for (const sm of buckets ?? []) {
        const scopeName = sm.scope?.name ?? sm.instrumentationLibrary?.name ?? null;
        for (const metric of sm.metrics ?? []) {
          const name = metric.name ?? '';
          if (metric.gauge) {
            for (const point of metric.gauge.dataPoints ?? []) {
              yield metricProjectionEntry(i, () =>
                numberPoint(metric, name, 'gauge', point, resourceAttributes, scopeName),
              );
              i += 1;
            }
            continue;
          }
          if (metric.sum) {
            for (const point of metric.sum.dataPoints ?? []) {
              yield metricProjectionEntry(i, () =>
                numberPoint(metric, name, 'sum', point, resourceAttributes, scopeName),
              );
              i += 1;
            }
            continue;
          }
          if (metric.histogram) {
            for (const point of metric.histogram.dataPoints ?? []) {
              yield metricProjectionEntry(i, () =>
                histogramPoint(metric, name, point, resourceAttributes, scopeName),
              );
              i += 1;
            }
            continue;
          }
          if (metric.exponentialHistogram) {
            for (const point of metric.exponentialHistogram.dataPoints ?? []) {
              yield metricProjectionEntry(i, () =>
                exponentialHistogramPoint(metric, name, point, resourceAttributes, scopeName),
              );
              i += 1;
            }
            continue;
          }
          if (metric.summary) {
            for (const point of metric.summary.dataPoints ?? []) {
              yield metricProjectionEntry(i, () =>
                summaryPoint(metric, name, point, resourceAttributes, scopeName),
              );
              i += 1;
            }
          }
        }
      }
    }
  }
}

function metricProjectionEntry(
  index: number,
  project: () => OTelMetricPoint,
): DecodedOtlpMetricEntry {
  try {
    return { index, record: project() };
  } catch (err) {
    return { index, reason: err instanceof Error ? err.message : String(err) };
  }
}

function numberPoint(
  metric: OtlpJsonMetric,
  name: string,
  type: 'gauge' | 'sum',
  point: OtlpNumberDataPoint,
  resourceAttributes: Record<string, AttributeValue>,
  scopeName: string | null,
): OTelMetricPoint {
  const attributes = otlpKvsToAttributeRecord(point.attributes);
  const value =
    point.asDouble !== undefined
      ? finiteNumber(point.asDouble, 'metric value')
      : signedInt64Value(point.asInt, 'metric value');
  const metricType = type === 'sum' ? metric.sum : undefined;
  return normalizeTelemetryMetric({
    ...metricPointBase(metric, name, type, point, attributes, resourceAttributes, scopeName),
    value,
    exemplars: jsonOrNull(point.exemplars ?? null),
    ...(type === 'sum'
      ? {
          aggregation_temporality: aggregationTemporality(metricType?.aggregationTemporality),
          is_monotonic: metricType?.isMonotonic ?? false,
        }
      : {}),
  } as OTelMetricPointInput);
}

function histogramPoint(
  metric: OtlpJsonMetric,
  name: string,
  point: OtlpHistogramDataPoint,
  resourceAttributes: Record<string, AttributeValue>,
  scopeName: string | null,
): OTelMetricPoint {
  const attributes = otlpKvsToAttributeRecord(point.attributes);
  return normalizeTelemetryMetric({
    ...metricPointBase(metric, name, 'histogram', point, attributes, resourceAttributes, scopeName),
    aggregation_temporality: aggregationTemporality(metric.histogram?.aggregationTemporality),
    count: unsignedInt64Value(point.count, 'histogram count'),
    sum: optionalFiniteNumber(point.sum, 'histogram sum'),
    min: optionalFiniteNumber(point.min, 'histogram min'),
    max: optionalFiniteNumber(point.max, 'histogram max'),
    bucket_counts: (point.bucketCounts ?? []).map((value) =>
      unsignedInt64Value(value, 'histogram bucket count'),
    ),
    explicit_bounds: (point.explicitBounds ?? []).map((value) =>
      finiteNumber(value, 'histogram explicit bound'),
    ),
    exemplars: jsonOrNull(point.exemplars ?? null),
  });
}

function exponentialHistogramPoint(
  metric: OtlpJsonMetric,
  name: string,
  point: OtlpExponentialHistogramDataPoint,
  resourceAttributes: Record<string, AttributeValue>,
  scopeName: string | null,
): OTelMetricPoint {
  const attributes = otlpKvsToAttributeRecord(point.attributes);
  return normalizeTelemetryMetric({
    ...metricPointBase(
      metric,
      name,
      'exponential_histogram',
      point,
      attributes,
      resourceAttributes,
      scopeName,
    ),
    aggregation_temporality: aggregationTemporality(
      metric.exponentialHistogram?.aggregationTemporality,
    ),
    count: unsignedInt64Value(point.count, 'exponential histogram count'),
    sum: optionalFiniteNumber(point.sum, 'exponential histogram sum'),
    min: optionalFiniteNumber(point.min, 'exponential histogram min'),
    max: optionalFiniteNumber(point.max, 'exponential histogram max'),
    scale: integerValue(point.scale ?? 0, 'exponential histogram scale'),
    zero_count: unsignedInt64Value(point.zeroCount, 'exponential histogram zero count'),
    zero_threshold: finiteNumber(point.zeroThreshold ?? 0, 'exponential histogram zero threshold'),
    positive: exponentialBuckets(point.positive, 'positive'),
    negative: exponentialBuckets(point.negative, 'negative'),
    exemplars: jsonOrNull(point.exemplars ?? null),
  });
}

function summaryPoint(
  metric: OtlpJsonMetric,
  name: string,
  point: OtlpSummaryDataPoint,
  resourceAttributes: Record<string, AttributeValue>,
  scopeName: string | null,
): OTelMetricPoint {
  const attributes = otlpKvsToAttributeRecord(point.attributes);
  return normalizeTelemetryMetric({
    ...metricPointBase(metric, name, 'summary', point, attributes, resourceAttributes, scopeName),
    count: unsignedInt64Value(point.count, 'summary count'),
    sum: optionalFiniteNumber(point.sum, 'summary sum'),
    quantile_values: (point.quantileValues ?? []).map((quantileValue) => ({
      quantile: finiteNumber(quantileValue.quantile, 'summary quantile'),
      value: finiteNumber(quantileValue.value, 'summary quantile value'),
    })),
  });
}

function metricPointBase<T extends OTelMetricPoint['type']>(
  metric: OtlpJsonMetric,
  name: string,
  type: T,
  point: { startTimeUnixNano?: string | number; timeUnixNano?: string | number },
  attributes: Record<string, AttributeValue>,
  resourceAttributes: Record<string, AttributeValue>,
  scopeName: string | null,
): {
  metric_name: string;
  description: string | null;
  unit: string | null;
  type: T;
  start_time_ms: number | null;
  time_ms: number;
  attributes: Record<string, AttributeValue>;
  resource_attributes: Record<string, AttributeValue>;
  scope_name: string | null;
} {
  return {
    metric_name: name,
    description: metric.description ?? null,
    unit: metric.unit ?? null,
    type,
    start_time_ms:
      point.startTimeUnixNano == null ? null : unixNanoToMillis(point.startTimeUnixNano),
    time_ms: unixNanoToMillis(point.timeUnixNano),
    attributes,
    resource_attributes: resourceAttributes,
    scope_name: scopeName,
  };
}

function eventNameFrom(
  record: OtlpJsonLogRecord,
  attributes: Record<string, AttributeValue>,
  body: JsonValue,
): string | null {
  if (record.eventName) return record.eventName;
  const attrEventName = attributes['event.name'];
  if (typeof attrEventName === 'string' && attrEventName.length > 0) return attrEventName;
  const eventName = attributes['event_name'];
  if (typeof eventName === 'string' && eventName.length > 0) return eventName;
  if (typeof body === 'string' && body.startsWith('gen_ai.')) return body;
  return null;
}

function unixNanoToMillis(v: string | number | undefined): number {
  if (v === undefined || v === null) return 0;
  let nanos: bigint;
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0 || !Number.isInteger(v))
      throw new Error(`invalid unix_nano "${v}"`);
    nanos = BigInt(v);
  } else {
    if (!/^\d+$/.test(v)) throw new Error(`invalid unix_nano "${v}"`);
    nanos = BigInt(v);
  }
  const millis = Number(nanos / 1_000_000n);
  if (!Number.isSafeInteger(millis))
    throw new Error(`unix_millis out of safe integer range "${millis}"`);
  return millis;
}

function normaliseId(v: string): string {
  if (!v) throw new Error('empty trace_id/span_id');
  return v;
}

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const UINT64_MAX = (1n << 64n) - 1n;

function signedInt64Value(value: unknown, field: string): number | string {
  return normalizeIntegerValue(value, field, INT64_MIN, INT64_MAX);
}

function unsignedInt64Value(value: unknown, field: string): OTelUInt64 {
  if (value === undefined || value === null) return 0;
  return normalizeIntegerValue(value, field, 0n, UINT64_MAX);
}

function normalizeIntegerValue(
  value: unknown,
  field: string,
  minimum: bigint,
  maximum: bigint,
): number | string {
  let parsed: bigint;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`${field} must be a safe integer number or decimal string`);
    }
    parsed = BigInt(value);
  } else if (typeof value === 'string' && /^(?:0|-[1-9]\d*|[1-9]\d*)$/.test(value)) {
    parsed = BigInt(value);
  } else {
    throw new Error(`${field} must be an integer`);
  }
  if (parsed < minimum || parsed > maximum) throw new Error(`${field} is out of range`);
  const number = Number(parsed);
  return Number.isSafeInteger(number) ? number : parsed.toString();
}

function finiteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number`);
  }
  return value;
}

function optionalFiniteNumber(value: unknown, field: string): number | null {
  return value === undefined || value === null ? null : finiteNumber(value, field);
}

function integerValue(value: unknown, field: string): number {
  const number = finiteNumber(value, field);
  if (!Number.isInteger(number)) throw new Error(`${field} must be an integer`);
  return number;
}

function aggregationTemporality(
  value: number | string | undefined,
): 'UNSPECIFIED' | 'DELTA' | 'CUMULATIVE' {
  if (value === 1 || value === '1' || value === 'AGGREGATION_TEMPORALITY_DELTA') return 'DELTA';
  if (value === 2 || value === '2' || value === 'AGGREGATION_TEMPORALITY_CUMULATIVE') {
    return 'CUMULATIVE';
  }
  return 'UNSPECIFIED';
}

function exponentialBuckets(
  buckets: { offset?: number; bucketCounts?: Array<string | number> } | undefined,
  side: 'positive' | 'negative',
): { offset: number; bucket_counts: OTelUInt64[] } | null {
  if (!buckets) return null;
  return {
    offset: integerValue(buckets.offset ?? 0, `exponential histogram ${side} offset`),
    bucket_counts: (buckets.bucketCounts ?? []).map((value) =>
      unsignedInt64Value(value, `exponential histogram ${side} bucket count`),
    ),
  };
}

function jsonOrNull(value: unknown): JsonValue | null {
  return toJsonValue(value);
}

function anyValueToJsonOrNull(value: OtlpAnyValue | undefined): JsonValue {
  const converted = otlpAnyValueToAttributeValue(value);
  return converted.ok ? converted.value : null;
}
