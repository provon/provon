import { describe, expect, it } from 'vitest';
import { GEN_AI_OTLP_SAMPLE } from './__fixtures__/gen-ai.js';
import { decodeOtlpJson } from './decode.js';

const OTLP_JSON = {
  resourceSpans: [
    {
      resource: { attributes: [] },
      scopeSpans: [
        {
          spans: [
            {
              traceId: 'abc123',
              spanId: 'span-1',
              parentSpanId: 'root',
              name: 'tool.lookup_order',
              kind: 3, // CLIENT
              startTimeUnixNano: '1700000000000000000',
              endTimeUnixNano: '1700000000100000000',
              status: { code: 1 }, // OK
              attributes: [
                { key: 'user.id', value: { stringValue: 'user-123' } },
                { key: 'user.email', value: { stringValue: 'a.einstein@example.com' } },
                {
                  key: 'user.roles',
                  value: {
                    arrayValue: {
                      values: [{ stringValue: 'admin' }, { stringValue: 'reporting_user' }],
                    },
                  },
                },
                { key: 'enduser.id', value: { stringValue: 'legacy-user' } },
                { key: 'gen_ai.system', value: { stringValue: 'openai' } },
                { key: 'gen_ai.usage.input_tokens', value: { intValue: '42' } },
                { key: 'gen_ai.usage.output_tokens', value: { intValue: 17 } },
                { key: 'latency_ok', value: { boolValue: true } },
                { key: 'temperature', value: { doubleValue: 0.7 } },
                {
                  key: 'tags',
                  value: { arrayValue: { values: [{ stringValue: 'a' }, { stringValue: 'b' }] } },
                },
              ],
              events: [
                {
                  name: 'cache.miss',
                  timeUnixNano: '1700000000050000000',
                  attributes: [],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe('decodeOtlpJson', () => {
  it('projects a full OTLP span into the flat OTelSpan shape', () => {
    const { spans, rejected } = decodeOtlpJson(OTLP_JSON);
    expect(rejected).toEqual([]);
    expect(spans).toHaveLength(1);
    const s = spans[0]!;
    expect(s.trace_id).toBe('abc123');
    expect(s.span_id).toBe('span-1');
    expect(s.parent_span_id).toBe('root');
    expect(s.name).toBe('tool.lookup_order');
    expect(s.kind).toBe('CLIENT');
    expect(s.status).toBe('OK');
    expect(s.user_id).toBe('user-123');
    expect(s.user).toMatchObject({
      id: 'user-123',
      email: 'a.einstein@example.com',
      roles: ['admin', 'reporting_user'],
    });
    expect(s.attributes['enduser.id']).toBe('legacy-user');
    expect(s.attributes['gen_ai.system']).toBe('openai');
    expect(s.attributes['gen_ai.usage.input_tokens']).toBe(42);
    expect(s.attributes['gen_ai.usage.output_tokens']).toBe(17);
    expect(s.attributes['temperature']).toBe(0.7);
    expect(s.attributes['tags']).toEqual(['a', 'b']);
    expect(s.events[0]?.name).toBe('cache.miss');
    expect(s.start_ms).toBe(1700000000000);
    expect(s.end_ms).toBe(1700000000100);
    expect(s.events[0]?.time_ms).toBe(1700000000050);
  });

  it('extracts all GenAI semantic-convention span families into structured fields', () => {
    const { spans, rejected } = decodeOtlpJson(GEN_AI_OTLP_SAMPLE);
    expect(rejected).toEqual([]);
    expect(spans).toHaveLength(4);

    const inference = spans.find((span) => span.span_id === 'span-inference')!;
    expect(inference.gen_ai?.span_type).toBe('inference');
    expect(inference.gen_ai?.operation_name).toBe('chat');
    expect(inference.gen_ai?.provider_name).toBe('openai');
    expect(inference.gen_ai?.conversation_id).toBe('conv_weather_1');
    expect(inference.gen_ai?.output_type).toBe('text');
    expect(inference.gen_ai?.request.choice_count).toBe(2);
    expect(inference.gen_ai?.request.seed).toBe(100);
    expect(inference.gen_ai?.request.stream).toBe(true);
    expect(inference.gen_ai?.request.frequency_penalty).toBe(0.1);
    expect(inference.gen_ai?.request.max_tokens).toBe(512);
    expect(inference.gen_ai?.request.presence_penalty).toBe(0.2);
    expect(inference.gen_ai?.request.stop_sequences).toEqual(['forest', 'lived']);
    expect(inference.gen_ai?.request.temperature).toBe(0.7);
    expect(inference.gen_ai?.request.top_k).toBe(40);
    expect(inference.gen_ai?.request.top_p).toBe(0.95);
    expect(inference.gen_ai?.response.finish_reasons).toEqual(['stop', 'length']);
    expect(inference.gen_ai?.response.id).toBe('chatcmpl-test-1');
    expect(inference.gen_ai?.response.model).toBe('gpt-4.1-2025-04-14');
    expect(inference.gen_ai?.response.time_to_first_chunk).toBe(0.42);
    expect(inference.gen_ai?.usage.cache_creation_input_tokens).toBe(25);
    expect(inference.gen_ai?.usage.cache_read_input_tokens).toBe(50);
    expect(inference.gen_ai?.usage.input_tokens).toBe(120);
    expect(inference.gen_ai?.usage.output_tokens).toBe(180);
    expect(inference.gen_ai?.usage.reasoning_output_tokens).toBe(30);
    expect(inference.gen_ai?.server.address).toBe('api.openai.com');
    expect(inference.gen_ai?.server.port).toBe(443);
    expect(inference.gen_ai?.content.input_messages).toEqual(expect.any(Array));
    expect(inference.gen_ai?.content.output_messages).toEqual(expect.any(Array));
    expect(inference.gen_ai?.content.system_instructions).toEqual(expect.any(Array));
    expect(inference.gen_ai?.content.tool_definitions).toEqual(expect.any(Array));

    const embeddings = spans.find((span) => span.span_id === 'span-embeddings')!;
    expect(embeddings.gen_ai?.span_type).toBe('embeddings');
    expect(embeddings.gen_ai?.embeddings.dimension_count).toBe(1024);
    expect(embeddings.gen_ai?.request.encoding_formats).toEqual(['float', 'base64']);

    const retrieval = spans.find((span) => span.span_id === 'span-retrieval')!;
    expect(retrieval.gen_ai?.span_type).toBe('retrieval');
    expect(retrieval.gen_ai?.retrieval.data_source_id).toBe('H7STPQYOND');
    expect(retrieval.gen_ai?.retrieval.query_text).toBe('What is the weather in Paris?');
    expect(retrieval.gen_ai?.retrieval.documents).toEqual(expect.any(Array));

    const tool = spans.find((span) => span.span_id === 'span-tool')!;
    expect(tool.gen_ai?.span_type).toBe('execute_tool');
    expect(tool.gen_ai?.error_type).toBe('timeout');
    expect(tool.gen_ai?.tool.name).toBe('get_weather');
    expect(tool.gen_ai?.tool.call_id).toBe('call_weather_1');
    expect(tool.gen_ai?.tool.description).toContain('weather');
    expect(tool.gen_ai?.tool.type).toBe('function');
    expect(tool.gen_ai?.tool.call_arguments).toEqual({ location: 'Paris', unit: 'fahrenheit' });
    expect(tool.gen_ai?.tool.call_result).toEqual({ error: 'provider timeout', retryable: true });
  });

  it('projects a realistic GenAI tool span with resource and nested tool payloads', () => {
    const toolArguments = {
      query: 'checkout failure after payment authorization',
      filters: {
        project_id: 'proj_live',
        environment: 'production',
        time_range: {
          from: '2026-06-29T14:00:00.000Z',
          to: '2026-06-29T14:30:00.000Z',
        },
      },
      include_snippets: true,
      limit: 5,
    };
    const payload = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              attr('service.name', 'checkout-agent'),
              attr('service.version', '2026.6.29'),
              attr('deployment.environment.name', 'production'),
              attr('telemetry.sdk.language', 'typescript'),
            ],
          },
          scopeSpans: [
            {
              scope: { name: '@opentelemetry/instrumentation-openai' },
              spans: [
                {
                  traceId: 'trace_checkout_1',
                  spanId: 'span_tool_search',
                  parentSpanId: 'span_model',
                  name: 'execute_tool search_traces',
                  kind: 1,
                  startTimeUnixNano: '1782732000000000000',
                  endTimeUnixNano: '1782732000350000000',
                  status: { code: 1 },
                  attributes: [
                    attr('user.id', 'user_123'),
                    attr('user.email', 'operator@example.com'),
                    attr('user.roles', ['admin', 'debugger']),
                    attr('gen_ai.operation.name', 'execute_tool'),
                    attr('gen_ai.provider.name', 'openai'),
                    attr('gen_ai.conversation.id', 'conv_checkout_1'),
                    attr('gen_ai.tool.name', 'search_traces'),
                    attr('gen_ai.tool.call.id', 'call_search_1'),
                    attr('gen_ai.tool.description', 'Search indexed production traces'),
                    attr('gen_ai.tool.type', 'function'),
                    attr('gen_ai.tool.call.arguments', JSON.stringify(toolArguments)),
                    attr('gen_ai.tool.call.result', {
                      status: 'ok',
                      documents: [
                        { id: 'trace_01J2A8', score: 0.94, title: 'Checkout workflow failed' },
                        { id: 'trace_01J2A9', score: 0.88, title: 'Payment provider timeout' },
                      ],
                    }),
                  ],
                  events: [
                    {
                      name: 'gen_ai.tool.output.preview',
                      timeUnixNano: '1782732000300000000',
                      attributes: [attr('document_count', 2), attr('top_score', 0.94)],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const { spans, rejected } = decodeOtlpJson(payload);

    expect(rejected).toEqual([]);
    expect(spans).toHaveLength(1);
    const span = spans[0]!;
    expect(span.resource_attributes).toMatchObject({
      'service.name': 'checkout-agent',
      'deployment.environment.name': 'production',
      'telemetry.sdk.language': 'typescript',
    });
    expect(span.user?.roles).toEqual(['admin', 'debugger']);
    expect(span.gen_ai?.span_type).toBe('execute_tool');
    expect(span.gen_ai?.conversation_id).toBe('conv_checkout_1');
    expect(span.gen_ai?.tool.name).toBe('search_traces');
    expect(span.gen_ai?.tool.call_arguments).toEqual(toolArguments);
    expect(span.gen_ai?.tool.call_result).toEqual({
      status: 'ok',
      documents: [
        { id: 'trace_01J2A8', score: 0.94, title: 'Checkout workflow failed' },
        { id: 'trace_01J2A9', score: 0.88, title: 'Payment provider timeout' },
      ],
    });
    expect(span.events[0]?.attributes).toMatchObject({ document_count: 2, top_score: 0.94 });
  });

  it('accepts legacy instrumentationLibrarySpans bucket', () => {
    const legacy = {
      resourceSpans: [
        {
          instrumentationLibrarySpans: [
            {
              spans: [
                {
                  traceId: 't',
                  spanId: 's',
                  name: 'old',
                  startTimeUnixNano: 0,
                  endTimeUnixNano: 1,
                },
              ],
            },
          ],
        },
      ],
    };
    const { spans } = decodeOtlpJson(legacy);
    expect(spans).toHaveLength(1);
  });

  it('rejects malformed spans without crashing the whole request', () => {
    const mixed = {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                { spanId: 'no-trace', name: 'n', startTimeUnixNano: 0, endTimeUnixNano: 1 },
                { traceId: 't', spanId: 's', name: 'ok', startTimeUnixNano: 0, endTimeUnixNano: 1 },
              ],
            },
          ],
        },
      ],
    };
    const { spans, rejected } = decodeOtlpJson(mixed);
    expect(spans).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });

  it('drops over-depth resource attributes without rejecting the span', () => {
    const payload = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: 'agent' } },
              { key: 'too.deep', value: nestedOtlpArrayValue(20_000) },
            ],
          },
          scopeSpans: [
            {
              spans: [
                { traceId: 't', spanId: 's', name: 'ok', startTimeUnixNano: 0, endTimeUnixNano: 1 },
              ],
            },
          ],
        },
      ],
    };

    const { spans, rejected } = decodeOtlpJson(payload);

    expect(rejected).toEqual([]);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.resource_attributes['service.name']).toBe('agent');
    expect(spans[0]?.resource_attributes['too.deep']).toBeUndefined();
  });

  it('drops over-depth GenAI tool argument JSON without rejecting the span', () => {
    const payload = {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: 't',
                  spanId: 's',
                  name: 'tool',
                  startTimeUnixNano: 0,
                  endTimeUnixNano: 1,
                  attributes: [
                    { key: 'gen_ai.operation.name', value: { stringValue: 'execute_tool' } },
                    {
                      key: 'gen_ai.tool.call.arguments',
                      value: { stringValue: nestedArrayJsonString(20_000) },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const { spans, rejected } = decodeOtlpJson(payload);

    expect(rejected).toEqual([]);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.gen_ai?.tool.call_arguments).toBeNull();
  });

  it('returns empty + single-rejection for non-objects', () => {
    const r = decodeOtlpJson(null);
    expect(r.spans).toEqual([]);
    expect(r.rejected).toHaveLength(1);
  });
});

function nestedOtlpArrayValue(depth: number): unknown {
  let value: unknown = { stringValue: 'leaf' };
  for (let i = 0; i < depth; i += 1) value = { arrayValue: { values: [value] } };
  return value;
}

function nestedArrayJsonString(depth: number): string {
  let value = 'null';
  for (let i = 0; i < depth; i += 1) value = `[${value}]`;
  return value;
}

function attr(key: string, value: unknown) {
  return { key, value: toOtlpAnyValue(value) };
}

function toOtlpAnyValue(value: unknown): unknown {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number')
    return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toOtlpAnyValue) } };
  if (value && typeof value === 'object') {
    return {
      kvlistValue: {
        values: Object.entries(value as Record<string, unknown>).map(([nestedKey, nestedValue]) =>
          attr(nestedKey, nestedValue),
        ),
      },
    };
  }
  return {};
}
