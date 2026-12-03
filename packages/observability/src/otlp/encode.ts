import {
  stableStringify,
  type AttributeValue,
  type OTelSpan,
  type SpanKind,
  type SpanStatusCode,
} from '@provon/telemetry-schema';
import type { OtlpAnyValue, OtlpKv } from './attributes.js';

export interface OtlpTraceExportRequest {
  resourceSpans: OtlpResourceSpans[];
}

export interface OtlpResourceSpans {
  resource: { attributes: OtlpKv[] };
  scopeSpans: OtlpScopeSpans[];
}

export interface OtlpScopeSpans {
  scope: { name: string };
  spans: OtlpJsonSpan[];
}

export interface OtlpJsonSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  status: { code: number };
  attributes: OtlpKv[];
  events?: Array<{
    name: string;
    timeUnixNano: string;
    attributes: OtlpKv[];
  }>;
}

interface ResourceGroup {
  attributes: Record<string, AttributeValue>;
  scopes: Map<string, OTelSpan[]>;
}

const SPAN_KIND_CODES: Record<SpanKind, number> = {
  UNSPECIFIED: 0,
  INTERNAL: 1,
  SERVER: 2,
  CLIENT: 3,
  PRODUCER: 4,
  CONSUMER: 5,
};

const STATUS_CODES: Record<SpanStatusCode, number> = {
  UNSET: 0,
  OK: 1,
  ERROR: 2,
};

export function encodeOtlpTraceExport(spans: readonly OTelSpan[]): OtlpTraceExportRequest {
  const resources = new Map<string, ResourceGroup>();

  for (const span of spans) {
    const resourceKey = stableStringify(span.resource_attributes);
    let resource = resources.get(resourceKey);
    if (!resource) {
      resource = { attributes: span.resource_attributes, scopes: new Map() };
      resources.set(resourceKey, resource);
    }

    const scopeName = span.scope_name ?? '';
    const scopeSpans = resource.scopes.get(scopeName);
    if (scopeSpans) {
      scopeSpans.push(span);
    } else {
      resource.scopes.set(scopeName, [span]);
    }
  }

  return {
    resourceSpans: [...resources.values()].map((resource) => ({
      resource: { attributes: attributeRecordToOtlpKvs(resource.attributes) },
      scopeSpans: [...resource.scopes.entries()].map(([scopeName, scopeSpans]) => ({
        scope: { name: scopeName },
        spans: scopeSpans.map(spanToOtlpJson),
      })),
    })),
  };
}

export function attributeRecordToOtlpKvs(
  attributes: Readonly<Record<string, AttributeValue>>,
): OtlpKv[] {
  return Object.entries(attributes).map(([key, value]) => ({
    key,
    value: attributeValueToOtlpAnyValue(value),
  }));
}

function spanToOtlpJson(span: OTelSpan): OtlpJsonSpan {
  return {
    traceId: span.trace_id,
    spanId: span.span_id,
    ...(span.parent_span_id ? { parentSpanId: span.parent_span_id } : {}),
    name: span.name,
    kind: SPAN_KIND_CODES[span.kind],
    startTimeUnixNano: millisToUnixNano(span.start_ms),
    endTimeUnixNano: millisToUnixNano(span.end_ms),
    status: { code: STATUS_CODES[span.status] },
    attributes: attributeRecordToOtlpKvs(span.attributes),
    ...(span.events.length > 0
      ? {
          events: span.events.map((event) => ({
            name: event.name,
            timeUnixNano: millisToUnixNano(event.time_ms),
            attributes: attributeRecordToOtlpKvs(event.attributes),
          })),
        }
      : {}),
  };
}

function attributeValueToOtlpAnyValue(value: AttributeValue): OtlpAnyValue {
  if (value === null) return {};
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(attributeValueToOtlpAnyValue) } };
  }
  return {
    kvlistValue: {
      values: Object.entries(value).map(([key, child]) => ({
        key,
        value: attributeValueToOtlpAnyValue(child),
      })),
    },
  };
}

function millisToUnixNano(value: number): string {
  return (BigInt(value) * 1_000_000n).toString();
}
