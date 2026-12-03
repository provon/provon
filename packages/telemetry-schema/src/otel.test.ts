import { describe, expect, it } from 'vitest';
import {
  genAIEventSemanticsFromLog,
  genAIMetricSemanticsFromMetric,
  genAISemanticsFromAttributes,
  OTelInt64Schema,
  OTelMetricPointSchema,
  OTelSpanSchema,
  OTelUInt64Schema,
  userSemanticsFromAttributes,
} from './index.js';

describe('OTLP integer and metric schemas', () => {
  it('uses numbers only for safe int64 values and decimal strings outside that range', () => {
    expect(OTelInt64Schema.parse(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    expect(OTelInt64Schema.parse('9007199254740992')).toBe('9007199254740992');
    expect(OTelUInt64Schema.parse('18446744073709551615')).toBe('18446744073709551615');

    expect(() => OTelInt64Schema.parse(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => OTelInt64Schema.parse('42')).toThrow();
    expect(() => OTelUInt64Schema.parse('18446744073709551616')).toThrow();
  });

  it('enforces type-specific metric fields and non-empty names', () => {
    expect(() =>
      OTelMetricPointSchema.parse({
        metric_name: '',
        type: 'gauge',
        time_ms: 1,
        value: 1,
      }),
    ).toThrow();

    expect(() =>
      OTelMetricPointSchema.parse({
        metric_name: 'request.duration',
        type: 'summary',
        time_ms: 1,
        count: 1,
        sum: 2,
        quantile_values: [],
        exemplars: [],
      }),
    ).toThrow();
  });
});

describe('OTelSpanSchema', () => {
  it('parses a minimal span with defaults filled in', () => {
    const s = OTelSpanSchema.parse({
      trace_id: 'abc',
      span_id: 'def',
      name: 'agent.turn',
      start_ms: 100,
      end_ms: 200,
    });
    expect(s.kind).toBe('INTERNAL');
    expect(s.status).toBe('UNSET');
    expect(s.attributes).toEqual({});
    expect(s.events).toEqual([]);
    expect(s.parent_span_id).toBeNull();
  });

  it('preserves attributes and events', () => {
    const s = OTelSpanSchema.parse({
      trace_id: 't',
      span_id: 's',
      name: 'tool.lookup_order',
      start_ms: 1,
      end_ms: 2,
      attributes: {
        'tool.args.order_id': 1234,
        'gen_ai.system': 'openai',
        'gen_ai.tool.call.arguments': { location: 'Paris', unit: 'fahrenheit' },
      },
      events: [{ name: 'cache.miss', time_ms: 1, attributes: {} }],
    });
    expect(s.attributes['tool.args.order_id']).toBe(1234);
    expect(s.attributes['gen_ai.tool.call.arguments']).toEqual({
      location: 'Paris',
      unit: 'fahrenheit',
    });
    expect(s.events[0]?.name).toBe('cache.miss');
  });

  it('derives structured GenAI semantic convention fields from attributes', () => {
    const genAi = genAISemanticsFromAttributes({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'get_weather',
      'gen_ai.tool.call.id': 'call_1',
      'gen_ai.tool.call.arguments': JSON.stringify({ location: 'Paris' }),
      'gen_ai.tool.call.result': { conditions: 'rainy' },
      'error.type': 'timeout',
    });

    expect(genAi?.span_type).toBe('execute_tool');
    expect(genAi?.tool.name).toBe('get_weather');
    expect(genAi?.tool.call_id).toBe('call_1');
    expect(genAi?.tool.call_arguments).toEqual({ location: 'Paris' });
    expect(genAi?.tool.call_result).toEqual({ conditions: 'rainy' });
    expect(genAi?.error_type).toBe('timeout');
  });

  it('drops over-depth structured GenAI JSON without overflowing the stack', () => {
    const genAi = genAISemanticsFromAttributes({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.call.arguments': nestedArrayJsonString(20_000),
    });

    expect(genAi?.tool.call_arguments).toBeNull();
  });

  it('derives standard OTel User fields from attributes', () => {
    const user = userSemanticsFromAttributes({
      'user.id': 'S-1-5-21-1000',
      'user.email': 'a.einstein@example.com',
      'user.full_name': 'Albert Einstein',
      'user.hash': '364fc68eaf4c8acec74a4e52d7d1feaa',
      'user.name': 'a.einstein',
      'user.roles': ['admin', 'reporting_user'],
      'enduser.id': 'legacy-user',
    });

    expect(user).toEqual({
      id: 'S-1-5-21-1000',
      email: 'a.einstein@example.com',
      full_name: 'Albert Einstein',
      hash: '364fc68eaf4c8acec74a4e52d7d1feaa',
      name: 'a.einstein',
      roles: ['admin', 'reporting_user'],
    });
  });

  it('ignores non-standard legacy user id attributes', () => {
    expect(userSemanticsFromAttributes({ 'enduser.id': 'legacy-user' })).toBeNull();
  });

  it('derives GenAI event semantics from any gen_ai log event', () => {
    const event = genAIEventSemanticsFromLog('gen_ai.client.inference.operation.details', {
      'gen_ai.operation.name': 'chat',
      'gen_ai.request.model': 'gpt-4o-mini',
    });

    expect(event?.event_name).toBe('gen_ai.client.inference.operation.details');
    expect(event?.evaluation).toBeNull();
    expect(event?.inference?.span_type).toBe('inference');
    expect(event?.inference?.request.model).toBe('gpt-4o-mini');
  });

  it('derives GenAI metric semantics from gen_ai metric names', () => {
    const metric = genAIMetricSemanticsFromMetric('gen_ai.client.token.usage', {
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'openai',
      'gen_ai.token.type': 'input',
      'gen_ai.request.model': 'gpt-4o-mini',
      'server.port': '443',
    });

    expect(metric).toEqual({
      metric_name: 'gen_ai.client.token.usage',
      operation_name: 'chat',
      provider_name: 'openai',
      token_type: 'input',
      request_model: 'gpt-4o-mini',
      response_model: null,
      error_type: null,
      server: {
        address: null,
        port: 443,
      },
    });
    expect(genAIMetricSemanticsFromMetric('http.server.duration', {})).toBeNull();
  });

  it('rejects missing trace_id', () => {
    expect(() =>
      OTelSpanSchema.parse({ span_id: 'x', name: 'n', start_ms: 0, end_ms: 1 }),
    ).toThrow();
  });

  it('rejects over-depth JSON attributes without overflowing the stack', () => {
    let caught: unknown;
    try {
      OTelSpanSchema.parse({
        trace_id: 't',
        span_id: 's',
        name: 'n',
        start_ms: 0,
        end_ms: 1,
        attributes: { deep: nestedArrayValue(20_000) },
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(RangeError);
  });

  it('rejects spans that exceed aggregate attribute and event budgets', () => {
    expect(() =>
      OTelSpanSchema.parse({
        trace_id: 't',
        span_id: 'too-many-attributes',
        name: 'n',
        start_ms: 0,
        end_ms: 1,
        attributes: Object.fromEntries(
          Array.from({ length: 513 }, (_, index) => [`attribute.${index}`, index]),
        ),
      }),
    ).toThrow('span attribute count exceeds 512');

    expect(() =>
      OTelSpanSchema.parse({
        trace_id: 't',
        span_id: 'too-many-events',
        name: 'n',
        start_ms: 0,
        end_ms: 1,
        events: Array.from({ length: 257 }, (_, index) => ({
          name: `event.${index}`,
          time_ms: index,
          attributes: {},
        })),
      }),
    ).toThrow('span event count exceeds 256');
  });

  it('rejects aggregate span text that exceeds the total byte budget', () => {
    const chunk = 'x'.repeat(256 * 1024);
    expect(() =>
      OTelSpanSchema.parse({
        trace_id: 't',
        span_id: 'too-much-text',
        name: 'n',
        start_ms: 0,
        end_ms: 1,
        attributes: Object.fromEntries(
          Array.from({ length: 17 }, (_, index) => [`chunk.${index}`, chunk]),
        ),
      }),
    ).toThrow('span total string bytes exceeds 4194304');
  });
});

function nestedArrayValue(depth: number): unknown {
  let value: unknown = null;
  for (let i = 0; i < depth; i += 1) value = [value];
  return value;
}

function nestedArrayJsonString(depth: number): string {
  let value = 'null';
  for (let i = 0; i < depth; i += 1) value = `[${value}]`;
  return value;
}
