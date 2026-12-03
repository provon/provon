import type {
  AttributeValue,
  OTelSpan,
  SpanEvent,
  SpanKind,
  SpanStatusCode,
} from '@provon/telemetry-schema';

export interface SpanInit {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind?: SpanKind;
  startMs: number;
  endMs: number;
  status?: SpanStatusCode;
  attributes: Record<string, AttributeValue>;
  conversationId?: string;
  resourceAttributes: Record<string, AttributeValue>;
  events?: SpanEvent[];
}

export function makeSpan(init: SpanInit): OTelSpan {
  const startMs = Math.max(0, Math.floor(init.startMs));
  const endMs = Math.max(startMs + 1, Math.floor(init.endMs));
  return {
    user_id: null,
    conversation_id: init.conversationId ?? null,
    trace_id: init.traceId,
    span_id: init.spanId,
    parent_span_id: init.parentSpanId ?? null,
    name: init.name,
    kind: init.kind ?? 'INTERNAL',
    start_ms: startMs,
    end_ms: endMs,
    status: init.status ?? 'UNSET',
    attributes: init.attributes,
    resource_attributes: init.resourceAttributes,
    scope_name: 'provon.dsh',
    events: init.events ?? [],
  };
}
