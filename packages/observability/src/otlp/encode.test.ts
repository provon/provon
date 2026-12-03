import type { OTelSpan } from '@provon/telemetry-schema';
import { describe, expect, it } from 'vitest';
import { decodeOtlpJson } from './decode.js';
import { encodeOtlpTraceExport } from './encode.js';

describe('encodeOtlpTraceExport', () => {
  it('round-trips normalized spans through the OTLP JSON envelope', () => {
    const span: OTelSpan = {
      user_id: null,
      conversation_id: 'conversation-1',
      trace_id: '0123456789abcdef0123456789abcdef',
      span_id: '0123456789abcdef',
      parent_span_id: null,
      name: 'Agent session',
      kind: 'INTERNAL',
      start_ms: 1_000,
      end_ms: 2_000,
      status: 'OK',
      attributes: {
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.conversation.id': 'conversation-1',
        'gen_ai.input.messages': [{ role: 'user', content: 'Hello' }],
      },
      resource_attributes: { 'service.name': 'agent' },
      scope_name: 'provon.agent-transcripts',
      events: [
        {
          name: 'checkpoint',
          time_ms: 1_500,
          attributes: { details: { attempt: 1 } },
        },
      ],
      user: null,
      gen_ai: null,
    };

    const decoded = decodeOtlpJson(encodeOtlpTraceExport([span]));

    expect(decoded.rejected).toEqual([]);
    expect(decoded.spans).toEqual([
      expect.objectContaining({
        trace_id: span.trace_id,
        span_id: span.span_id,
        name: span.name,
        kind: span.kind,
        start_ms: span.start_ms,
        end_ms: span.end_ms,
        status: span.status,
        attributes: span.attributes,
        resource_attributes: span.resource_attributes,
        scope_name: span.scope_name,
        events: span.events,
      }),
    ]);
  });
});
