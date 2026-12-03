import { describe, expect, it } from 'vitest';
import { iterateOtlpLogsJson, iterateOtlpMetricsJson } from './telemetry-decode.js';

describe('iterateOtlpLogsJson', () => {
  it('projects a realistic GenAI inference event log with structured message payloads', () => {
    const payload = {
      resourceLogs: [
        {
          resource: {
            attributes: [
              attr('service.name', 'checkout-agent'),
              attr('deployment.environment.name', 'production'),
              attr('service.version', '2026.6.29'),
            ],
          },
          scopeLogs: [
            {
              scope: { name: '@opentelemetry/instrumentation-openai' },
              logRecords: [
                {
                  timeUnixNano: '1782732000400000000',
                  observedTimeUnixNano: '1782732000401000000',
                  severityText: 'INFO',
                  eventName: 'gen_ai.client.inference.operation.details',
                  traceId: 'trace_checkout_1',
                  spanId: 'span_model',
                  body: { stringValue: 'gen_ai.client.inference.operation.details' },
                  attributes: [
                    attr('gen_ai.operation.name', 'chat'),
                    attr('gen_ai.provider.name', 'openai'),
                    attr('gen_ai.conversation.id', 'conv_checkout_1'),
                    attr('gen_ai.request.model', 'gpt-4.1'),
                    attr('gen_ai.response.model', 'gpt-4.1-2026-06-01'),
                    attr('gen_ai.usage.input_tokens', 712),
                    attr('gen_ai.usage.output_tokens', 148),
                    attr('gen_ai.input.messages', [
                      {
                        role: 'user',
                        content: [{ type: 'text', text: 'Why did checkout fail in production?' }],
                      },
                      {
                        role: 'assistant',
                        tool_calls: [
                          {
                            id: 'call_search_1',
                            type: 'function',
                            function: {
                              name: 'search_traces',
                              arguments: {
                                query: 'checkout failure',
                                filters: { environment: 'production', status: 'ERROR' },
                              },
                            },
                          },
                        ],
                      },
                    ]),
                    attr('gen_ai.output.messages', [
                      {
                        role: 'assistant',
                        content: [
                          {
                            type: 'text',
                            text: 'The dominant failure is payment provider timeout.',
                          },
                        ],
                        finish_reason: 'stop',
                      },
                    ]),
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const decoded = collectOtlpLogs(payload);

    expect(decoded.rejected).toEqual([]);
    expect(decoded.logs).toHaveLength(1);
    const log = decoded.logs[0]!;
    expect(log.resource_attributes['service.name']).toBe('checkout-agent');
    expect(log.gen_ai_event?.event_name).toBe('gen_ai.client.inference.operation.details');
    expect(log.gen_ai_event?.inference?.operation_name).toBe('chat');
    expect(log.gen_ai_event?.inference?.conversation_id).toBe('conv_checkout_1');
    expect(log.gen_ai_event?.inference?.usage.input_tokens).toBe(712);
    expect(log.gen_ai_event?.inference?.content.input_messages).toEqual(expect.any(Array));
    expect(log.gen_ai_event?.inference?.content.output_messages).toEqual(expect.any(Array));
  });
});

describe('iterateOtlpMetricsJson', () => {
  it('projects realistic GenAI token usage metric dimensions', () => {
    const payload = {
      resourceMetrics: [
        {
          resource: {
            attributes: [
              attr('service.name', 'checkout-agent'),
              attr('deployment.environment.name', 'production'),
            ],
          },
          scopeMetrics: [
            {
              scope: { name: '@opentelemetry/instrumentation-openai' },
              metrics: [
                {
                  name: 'gen_ai.client.token.usage',
                  description: 'Number of input and output tokens used by GenAI requests.',
                  unit: '{token}',
                  sum: {
                    dataPoints: [
                      {
                        startTimeUnixNano: '1782732000000000000',
                        timeUnixNano: '1782732000400000000',
                        asInt: '712',
                        attributes: [
                          attr('gen_ai.operation.name', 'chat'),
                          attr('gen_ai.provider.name', 'openai'),
                          attr('gen_ai.token.type', 'input'),
                          attr('gen_ai.request.model', 'gpt-4.1'),
                          attr('gen_ai.response.model', 'gpt-4.1-2026-06-01'),
                          attr('server.address', 'api.openai.com'),
                          attr('server.port', 443),
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const decoded = collectOtlpMetrics(payload);

    expect(decoded.rejected).toEqual([]);
    expect(decoded.metrics).toHaveLength(1);
    const metric = decoded.metrics[0]!;
    expect(metric.metric_name).toBe('gen_ai.client.token.usage');
    expect(metric.value).toBe(712);
    expect(metric.resource_attributes['service.name']).toBe('checkout-agent');
    expect(metric.gen_ai_metric).toMatchObject({
      operation_name: 'chat',
      provider_name: 'openai',
      token_type: 'input',
      request_model: 'gpt-4.1',
      response_model: 'gpt-4.1-2026-06-01',
      server: { address: 'api.openai.com', port: 443 },
    });
  });

  it('preserves type-specific metric data and lossless int64 values', () => {
    const payload = {
      resourceMetrics: [
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'queue.depth',
                  gauge: {
                    dataPoints: [
                      {
                        timeUnixNano: '1700000000000000000',
                        asInt: '9223372036854775807',
                      },
                    ],
                  },
                },
                {
                  name: 'request.size',
                  exponentialHistogram: {
                    aggregationTemporality: 2,
                    dataPoints: [
                      {
                        timeUnixNano: '1700000000000000000',
                        count: '18446744073709551615',
                        sum: 18,
                        scale: -3,
                        zeroCount: '9007199254740992',
                        zeroThreshold: 0.001,
                        positive: {
                          offset: 4,
                          bucketCounts: ['1', '9007199254740993'],
                        },
                        negative: { offset: -2, bucketCounts: ['2'] },
                      },
                    ],
                  },
                },
                {
                  name: 'request.latency',
                  summary: {
                    dataPoints: [
                      {
                        timeUnixNano: '1700000000000000000',
                        count: '2',
                        sum: 30,
                        quantileValues: [
                          { quantile: 0.5, value: 10 },
                          { quantile: 0.99, value: 20 },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const decoded = collectOtlpMetrics(payload);

    expect(decoded.rejected).toEqual([]);
    expect(decoded.metrics[0]).toMatchObject({
      type: 'gauge',
      value: '9223372036854775807',
    });
    expect(decoded.metrics[1]).toMatchObject({
      type: 'exponential_histogram',
      aggregation_temporality: 'CUMULATIVE',
      count: '18446744073709551615',
      scale: -3,
      zero_count: '9007199254740992',
      zero_threshold: 0.001,
      positive: { offset: 4, bucket_counts: [1, '9007199254740993'] },
      negative: { offset: -2, bucket_counts: [2] },
    });
    expect(decoded.metrics[2]).toMatchObject({
      type: 'summary',
      count: 2,
      sum: 30,
      quantile_values: [
        { quantile: 0.5, value: 10 },
        { quantile: 0.99, value: 20 },
      ],
    });
    expect(decoded.metrics[2]).not.toHaveProperty('exemplars');
  });

  it('rejects missing metric names and lossy numeric int64 inputs through the normalized schema', () => {
    const payload = {
      resourceMetrics: [
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  gauge: {
                    dataPoints: [{ timeUnixNano: '1700000000000000000', asInt: '1' }],
                  },
                },
                {
                  name: 'unsafe.numeric.int64',
                  gauge: {
                    dataPoints: [
                      {
                        timeUnixNano: '1700000000000000000',
                        asInt: Number.MAX_SAFE_INTEGER + 1,
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const decoded = collectOtlpMetrics(payload);

    expect(decoded.metrics).toEqual([]);
    expect(decoded.rejected).toHaveLength(2);
    expect(decoded.rejected[0]?.reason).toContain('metric_name');
    expect(decoded.rejected[1]?.reason).toContain(
      'metric value must be a safe integer number or decimal string',
    );
  });

  it('rejects malformed metric data points without failing the whole payload', () => {
    const payload = {
      resourceMetrics: [
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'provon.request.duration',
                  gauge: {
                    dataPoints: [
                      { timeUnixNano: '1700000000000000000', asDouble: 1 },
                      { timeUnixNano: 'bad', asDouble: 2 },
                      { timeUnixNano: '1700000000001000000', asDouble: 3 },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const decoded = collectOtlpMetrics(payload);

    expect(decoded.metrics).toHaveLength(2);
    expect(decoded.metrics.map((metric) => metric.value)).toEqual([1, 3]);
    expect(decoded.rejected).toEqual([
      {
        index: 1,
        reason: 'invalid unix_nano "bad"',
      },
    ]);
  });

  it('drops over-depth resource attributes without rejecting metric points', () => {
    const payload = {
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: 'agent' } },
              { key: 'too.deep', value: nestedOtlpArrayValue(20_000) },
            ],
          },
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'provon.request.duration',
                  gauge: {
                    dataPoints: [{ timeUnixNano: '1700000000000000000', asDouble: 1 }],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const decoded = collectOtlpMetrics(payload);

    expect(decoded.rejected).toEqual([]);
    expect(decoded.metrics).toHaveLength(1);
    expect(decoded.metrics[0]?.resource_attributes['service.name']).toBe('agent');
    expect(decoded.metrics[0]?.resource_attributes['too.deep']).toBeUndefined();
  });
});

function nestedOtlpArrayValue(depth: number): unknown {
  let value: unknown = { stringValue: 'leaf' };
  for (let i = 0; i < depth; i += 1) value = { arrayValue: { values: [value] } };
  return value;
}

function collectOtlpLogs(raw: unknown) {
  const entries = Array.from(iterateOtlpLogsJson(raw));
  return {
    logs: entries.flatMap((entry) => ('record' in entry ? [entry.record] : [])),
    rejected: entries.filter((entry) => 'reason' in entry),
  };
}

function collectOtlpMetrics(raw: unknown) {
  const entries = Array.from(iterateOtlpMetricsJson(raw));
  return {
    metrics: entries.flatMap((entry) => ('record' in entry ? [entry.record] : [])),
    rejected: entries.filter((entry) => 'reason' in entry),
  };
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
