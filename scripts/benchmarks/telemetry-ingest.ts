import { performance } from 'node:perf_hooks';
import { decodeOtlpJson } from '@provon/observability/otlp/decode';
import {
  iterateOtlpLogsJson,
  iterateOtlpMetricsJson,
} from '@provon/observability/otlp/telemetry-decode';
import { type JsonValue } from '@provon/telemetry-schema';
import { otlpKvsToAttributeRecord, type OtlpAnyValue } from '@provon/observability/otlp/attributes';

interface BenchOptions {
  iterations: number;
  decodeIterations: number;
  warmup: number;
  deepDepth: number;
}

interface BenchResult {
  scenario: string;
  implementation: string;
  iterations: number;
  totalMs: number;
  opsPerSec: number;
  error: string | null;
}

interface ProbeResult {
  scenario: string;
  implementation: string;
  totalMs: number;
  outcome: string;
}

interface OtlpKv {
  key: string;
  value?: OtlpAnyValue;
}

const options = parseArgs(process.argv.slice(2));
let sink = 0;

const smallOtlpKvs: OtlpKv[] = [
  { key: 'service.name', value: { stringValue: 'agent' } },
  { key: 'gen_ai.operation.name', value: { stringValue: 'execute_tool' } },
  { key: 'gen_ai.usage.input_tokens', value: { intValue: '120' } },
  {
    key: 'gen_ai.tool.call.arguments',
    value: {
      kvlistValue: {
        values: [
          { key: 'location', value: { stringValue: 'Paris' } },
          { key: 'unit', value: { stringValue: 'fahrenheit' } },
          { key: 'count', value: { intValue: 3 } },
        ],
      },
    },
  },
  {
    key: 'tags',
    value: { arrayValue: { values: [{ stringValue: 'a' }, { stringValue: 'b' }] } },
  },
];
const smallOtlpPayload = {
  resourceSpans: [
    {
      resource: { attributes: smallOtlpKvs },
      scopeSpans: [
        {
          spans: Array.from({ length: 10 }, (_, index) => ({
            traceId: `trace-${index}`,
            spanId: `span-${index}`,
            name: 'execute_tool get_weather',
            startTimeUnixNano: '1700000000000000000',
            endTimeUnixNano: '1700000000100000000',
            attributes: smallOtlpKvs,
          })),
        },
      ],
    },
  ],
};

const realisticToolArguments = {
  query: 'checkout failure after payment authorization',
  filters: {
    project_id: 'proj_live',
    environment: 'production',
    status: 'ERROR',
    time_range: {
      from: '2026-06-29T14:00:00.000Z',
      to: '2026-06-29T14:30:00.000Z',
    },
  },
  include_snippets: true,
  limit: 5,
};
const realisticToolArgumentsText = JSON.stringify(realisticToolArguments);
const realisticMessages = [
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
          arguments: realisticToolArguments,
        },
      },
    ],
  },
  {
    role: 'tool',
    tool_call_id: 'call_search_1',
    content: [{ type: 'text', text: '2 matching production traces found.' }],
  },
];
const realisticRetrievalDocuments = [
  {
    id: 'trace_01J2A8',
    score: 0.94,
    title: 'Checkout workflow failed after authorize_payment',
    metadata: { environment: 'production', service: 'checkout-agent', span_id: 'span_tool_1' },
  },
  {
    id: 'trace_01J2A9',
    score: 0.88,
    title: 'Payment provider timeout and retry',
    metadata: { environment: 'production', service: 'payment-router', span_id: 'span_model_2' },
  },
];
const realisticResourceKvs: OtlpKv[] = [
  attr('service.name', 'checkout-agent'),
  attr('service.version', '2026.6.29'),
  attr('deployment.environment.name', 'production'),
  attr('telemetry.sdk.language', 'typescript'),
];
const realisticSpanKvs: OtlpKv[] = [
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
  attr('gen_ai.tool.call.arguments', realisticToolArgumentsText),
  attr('gen_ai.tool.call.result', {
    status: 'ok',
    documents: realisticRetrievalDocuments,
  }),
];
const realisticOtlpTracePayload = {
  resourceSpans: [
    {
      resource: { attributes: realisticResourceKvs },
      scopeSpans: [
        {
          scope: { name: '@opentelemetry/instrumentation-openai' },
          spans: [
            {
              traceId: 'trace_checkout_1',
              spanId: 'span_model',
              name: 'chat gpt-4.1',
              kind: 3,
              startTimeUnixNano: '1782732000000000000',
              endTimeUnixNano: '1782732000400000000',
              status: { code: 1 },
              attributes: [
                attr('gen_ai.operation.name', 'chat'),
                attr('gen_ai.provider.name', 'openai'),
                attr('gen_ai.conversation.id', 'conv_checkout_1'),
                attr('gen_ai.request.model', 'gpt-4.1'),
                attr('gen_ai.response.model', 'gpt-4.1-2026-06-01'),
                attr('gen_ai.usage.input_tokens', 712),
                attr('gen_ai.usage.output_tokens', 148),
                attr('gen_ai.input.messages', realisticMessages),
              ],
            },
            {
              traceId: 'trace_checkout_1',
              spanId: 'span_retrieval',
              parentSpanId: 'span_model',
              name: 'retrieval checkout traces',
              kind: 3,
              startTimeUnixNano: '1782732000050000000',
              endTimeUnixNano: '1782732000120000000',
              status: { code: 1 },
              attributes: [
                attr('gen_ai.operation.name', 'retrieval'),
                attr('gen_ai.retrieval.query.text', realisticToolArguments.query),
                attr('gen_ai.retrieval.documents', realisticRetrievalDocuments),
              ],
            },
            {
              traceId: 'trace_checkout_1',
              spanId: 'span_tool_search',
              parentSpanId: 'span_model',
              name: 'execute_tool search_traces',
              kind: 1,
              startTimeUnixNano: '1782732000120000000',
              endTimeUnixNano: '1782732000350000000',
              status: { code: 1 },
              attributes: realisticSpanKvs,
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
const realisticOtlpLogsPayload = {
  resourceLogs: [
    {
      resource: { attributes: realisticResourceKvs },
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
                attr('gen_ai.input.messages', realisticMessages),
              ],
            },
          ],
        },
      ],
    },
  ],
};
const realisticOtlpMetricsPayload = {
  resourceMetrics: [
    {
      resource: { attributes: realisticResourceKvs },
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
                  {
                    startTimeUnixNano: '1782732000000000000',
                    timeUnixNano: '1782732000400000000',
                    asInt: '148',
                    attributes: [
                      attr('gen_ai.operation.name', 'chat'),
                      attr('gen_ai.provider.name', 'openai'),
                      attr('gen_ai.token.type', 'output'),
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
const benchmarkPairs = [
  {
    scenario: 'otlp.anyvalue.small-attributes',
    iterations: options.iterations,
    legacy: () => legacyKvsToRecord(smallOtlpKvs),
    current: () => otlpKvsToAttributeRecord(smallOtlpKvs),
  },
  {
    scenario: 'otlp.anyvalue.realistic-span-attrs',
    iterations: options.iterations,
    legacy: () => legacyKvsToRecord(realisticSpanKvs),
    current: () => otlpKvsToAttributeRecord(realisticSpanKvs),
  },
  {
    scenario: 'otlp.decode.small-batch',
    iterations: options.decodeIterations,
    legacy: () => legacyDecodeOtlpJson(smallOtlpPayload),
    current: () => decodeOtlpJson(smallOtlpPayload),
  },
  {
    scenario: 'otlp.decode.realistic-genai-trace',
    iterations: options.decodeIterations,
    legacy: () => legacyDecodeOtlpJson(realisticOtlpTracePayload),
    current: () => decodeOtlpJson(realisticOtlpTracePayload),
  },
  {
    scenario: 'otlp.decode.realistic-genai-log',
    iterations: options.decodeIterations,
    legacy: () => legacyDecodeOtlpLogsJson(realisticOtlpLogsPayload),
    current: () => Array.from(iterateOtlpLogsJson(realisticOtlpLogsPayload)),
  },
  {
    scenario: 'otlp.decode.realistic-genai-metric',
    iterations: options.decodeIterations,
    legacy: () => legacyDecodeOtlpMetricsJson(realisticOtlpMetricsPayload),
    current: () => Array.from(iterateOtlpMetricsJson(realisticOtlpMetricsPayload)),
  },
];

const benchResults: BenchResult[] = [];
for (const pair of benchmarkPairs) {
  benchResults.push(
    runBench(pair.scenario, 'legacy-recursive', pair.iterations, options.warmup, pair.legacy),
  );
  benchResults.push(
    runBench(pair.scenario, 'bounded-fast', pair.iterations, options.warmup, pair.current),
  );
}

const deepOtlpValue = nestedOtlpArrayValue(options.deepDepth);
const deepOtlpPayload = {
  resourceSpans: [
    {
      resource: {
        attributes: [
          { key: 'service.name', value: { stringValue: 'agent' } },
          { key: 'too.deep', value: deepOtlpValue },
        ],
      },
      scopeSpans: [
        {
          spans: [
            {
              traceId: 'trace-deep',
              spanId: 'span-deep',
              name: 'deep',
              startTimeUnixNano: 0,
              endTimeUnixNano: 1,
            },
          ],
        },
      ],
    },
  ],
};

const probeResults: ProbeResult[] = [
  runProbe('otlp.anyvalue.over-depth-resource-attr', 'legacy-recursive', () =>
    legacyKvsToRecord([{ key: 'too.deep', value: deepOtlpValue }]),
  ),
  runProbe('otlp.anyvalue.over-depth-resource-attr', 'bounded-fast', () =>
    otlpKvsToAttributeRecord([{ key: 'too.deep', value: deepOtlpValue }]),
  ),
  runProbe('otlp.decode.over-depth-resource-attr', 'legacy-recursive', () =>
    legacyDecodeOtlpJson(deepOtlpPayload),
  ),
  runProbe('otlp.decode.over-depth-resource-attr', 'bounded-fast', () =>
    decodeOtlpJson(deepOtlpPayload),
  ),
];

printBenchResults(benchResults);
printProbeResults(probeResults);

if (sink === Number.MIN_SAFE_INTEGER) console.log('sink', sink);

function runBench(
  scenario: string,
  implementation: BenchResult['implementation'],
  iterations: number,
  warmup: number,
  fn: () => unknown,
): BenchResult {
  try {
    for (let i = 0; i < warmup; i += 1) consume(fn());
    const started = performance.now();
    for (let i = 0; i < iterations; i += 1) consume(fn());
    const totalMs = performance.now() - started;
    return {
      scenario,
      implementation,
      iterations,
      totalMs,
      opsPerSec: iterations / (totalMs / 1000),
      error: null,
    };
  } catch (err) {
    return {
      scenario,
      implementation,
      iterations,
      totalMs: 0,
      opsPerSec: 0,
      error: errorName(err),
    };
  }
}

function runProbe(
  scenario: string,
  implementation: ProbeResult['implementation'],
  fn: () => unknown,
): ProbeResult {
  const started = performance.now();
  try {
    const value = fn();
    consume(value);
    return {
      scenario,
      implementation,
      totalMs: performance.now() - started,
      outcome: probeOutcome(value),
    };
  } catch (err) {
    return {
      scenario,
      implementation,
      totalMs: performance.now() - started,
      outcome: errorName(err),
    };
  }
}

function probeOutcome(value: unknown): string {
  if (typeof value === 'boolean') return `returned ${value}`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record['ok'] === 'boolean') {
      return record['ok'] ? 'accepted' : `rejected: ${String(record['reason'] ?? 'unknown')}`;
    }
    if (Array.isArray(record['spans'])) {
      const rejected = Array.isArray(record['rejected']) ? record['rejected'].length : 0;
      return `spans=${record['spans'].length} rejected=${rejected}`;
    }
    const tool = record['tool'];
    if (tool && typeof tool === 'object') {
      const args = (tool as Record<string, unknown>)['call_arguments'];
      return args === null ? 'tool_args=null' : 'tool_args=present';
    }
    return `keys=${Object.keys(record).length}`;
  }
  return 'ok';
}

function printBenchResults(results: BenchResult[]): void {
  console.log('Telemetry ingest/core bounded normalizer benchmark');
  console.log(
    `iterations=${options.iterations} decodeIterations=${options.decodeIterations} warmup=${options.warmup} deepDepth=${options.deepDepth}`,
  );
  console.log('');
  console.log(
    [
      pad('scenario', 38),
      pad('implementation', 18),
      pad('iters', 10),
      pad('ms', 12),
      pad('ops/sec', 14),
      pad('vs baseline', 12),
    ].join('  '),
  );
  console.log('-'.repeat(112));

  const baselineByScenario = new Map<string, BenchResult>();
  for (const result of results) {
    if (!baselineByScenario.has(result.scenario)) baselineByScenario.set(result.scenario, result);
  }

  for (const result of results) {
    const baseline = baselineByScenario.get(result.scenario);
    const ratio =
      result !== baseline && baseline && baseline.opsPerSec > 0
        ? `${(result.opsPerSec / baseline.opsPerSec).toFixed(2)}x`
        : '-';
    console.log(
      [
        pad(result.scenario, 38),
        pad(result.implementation, 18),
        pad(String(result.iterations), 10),
        pad(result.error ? result.error : result.totalMs.toFixed(2), 12),
        pad(result.error ? '-' : result.opsPerSec.toFixed(0), 14),
        pad(result.error ? '-' : ratio, 12),
      ].join('  '),
    );
  }
}

function printProbeResults(results: ProbeResult[]): void {
  console.log('');
  console.log('Pathological over-depth probes');
  console.log(
    [pad('scenario', 42), pad('implementation', 18), pad('ms', 12), pad('outcome', 30)].join('  '),
  );
  console.log('-'.repeat(108));
  for (const result of results) {
    console.log(
      [
        pad(result.scenario, 42),
        pad(result.implementation, 18),
        pad(result.totalMs.toFixed(2), 12),
        pad(result.outcome, 30),
      ].join('  '),
    );
  }
}

function legacyDecodeMaybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

function legacyIsJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  const valueType = typeof value;
  if (valueType === 'string' || valueType === 'boolean') return true;
  if (valueType === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(legacyIsJsonValue);
  if (valueType === 'object') {
    return Object.values(value as Record<string, unknown>).every(legacyIsJsonValue);
  }
  return false;
}

function legacyToJsonValue(value: unknown): JsonValue | null {
  const decoded = legacyDecodeMaybeJson(value);
  return legacyIsJsonValue(decoded) ? decoded : null;
}

function legacyStructuredAttr(attributes: Record<string, unknown>, key: string): JsonValue | null {
  return legacyToJsonValue(attributes[key]);
}

function legacyGenAISemanticsFromAttributes(attributes: Record<string, unknown>): unknown {
  return {
    span_type: 'execute_tool',
    operation_name: attributes['gen_ai.operation.name'] ?? null,
    tool: {
      name: attributes['gen_ai.tool.name'] ?? null,
      call_id: attributes['gen_ai.tool.call.id'] ?? null,
      call_arguments: legacyStructuredAttr(attributes, 'gen_ai.tool.call.arguments'),
      call_result: legacyStructuredAttr(attributes, 'gen_ai.tool.call.result'),
    },
  };
}

function legacyKvsToRecord(kvs: readonly OtlpKv[] | undefined): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  for (const kv of kvs ?? []) out[kv.key] = legacyAnyValueToJs(kv.value);
  return out;
}

function legacyAnyValueToJs(value: OtlpAnyValue | undefined): JsonValue {
  if (!value) return null;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.intValue !== undefined) {
    const parsed = typeof value.intValue === 'string' ? Number(value.intValue) : value.intValue;
    return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
  }
  if (value.doubleValue !== undefined) return value.doubleValue;
  if (value.arrayValue?.values) return value.arrayValue.values.map(legacyAnyValueToJs);
  if (value.kvlistValue?.values) {
    const out: Record<string, JsonValue> = {};
    for (const kv of value.kvlistValue.values) out[kv.key ?? ''] = legacyAnyValueToJs(kv.value);
    return out;
  }
  if (value.bytesValue !== undefined) return value.bytesValue;
  return null;
}

function legacyDecodeOtlpJson(raw: unknown): unknown {
  const root = raw as {
    resourceSpans?: Array<{
      resource?: { attributes?: OtlpKv[] };
      scopeSpans?: Array<{
        scope?: { name?: string };
        spans?: Array<{
          traceId?: string;
          spanId?: string;
          name?: string;
          startTimeUnixNano?: string | number;
          endTimeUnixNano?: string | number;
          attributes?: OtlpKv[];
        }>;
      }>;
    }>;
  };
  const spans: unknown[] = [];
  for (const resourceSpan of root.resourceSpans ?? []) {
    const resourceAttributes = legacyKvsToRecord(resourceSpan.resource?.attributes);
    if (!legacyIsJsonValue(resourceAttributes)) throw new Error('invalid resource attributes');
    for (const scopeSpan of resourceSpan.scopeSpans ?? []) {
      for (const span of scopeSpan.spans ?? []) {
        const attributes = legacyKvsToRecord(span.attributes);
        if (!legacyIsJsonValue(attributes)) throw new Error('invalid attributes');
        const projected = {
          trace_id: span.traceId ?? '',
          span_id: span.spanId ?? '',
          name: span.name ?? '',
          start_ms: unixNanoToMillis(span.startTimeUnixNano),
          end_ms: unixNanoToMillis(span.endTimeUnixNano),
          attributes,
          resource_attributes: resourceAttributes,
          gen_ai: legacyGenAISemanticsFromAttributes(attributes),
        };
        consume(projected);
        spans.push(projected);
      }
    }
  }
  return { spans, rejected: [] };
}

function legacyDecodeOtlpLogsJson(raw: unknown): unknown {
  const root = raw as {
    resourceLogs?: Array<{
      resource?: { attributes?: OtlpKv[] };
      scopeLogs?: Array<{
        scope?: { name?: string };
        logRecords?: Array<{
          timeUnixNano?: string | number;
          observedTimeUnixNano?: string | number;
          severityText?: string;
          body?: OtlpAnyValue;
          attributes?: OtlpKv[];
          traceId?: string;
          spanId?: string;
          eventName?: string;
        }>;
      }>;
    }>;
  };
  const logs: unknown[] = [];
  for (const resourceLog of root.resourceLogs ?? []) {
    const resourceAttributes = legacyKvsToRecord(resourceLog.resource?.attributes);
    if (!legacyIsJsonValue(resourceAttributes)) throw new Error('invalid resource attributes');
    for (const scopeLog of resourceLog.scopeLogs ?? []) {
      for (const log of scopeLog.logRecords ?? []) {
        const attributes = legacyKvsToRecord(log.attributes);
        if (!legacyIsJsonValue(attributes)) throw new Error('invalid attributes');
        const projected = {
          trace_id: log.traceId ?? null,
          span_id: log.spanId ?? null,
          time_ms: unixNanoToMillis(log.timeUnixNano),
          observed_time_ms:
            log.observedTimeUnixNano == null ? null : unixNanoToMillis(log.observedTimeUnixNano),
          severity_text: log.severityText ?? null,
          body: legacyAnyValueToJs(log.body),
          attributes,
          resource_attributes: resourceAttributes,
          event_name: log.eventName ?? null,
          gen_ai_event: legacyGenAISemanticsFromAttributes(attributes),
        };
        consume(projected);
        logs.push(projected);
      }
    }
  }
  return { logs, rejected: [] };
}

function legacyDecodeOtlpMetricsJson(raw: unknown): unknown {
  const root = raw as {
    resourceMetrics?: Array<{
      resource?: { attributes?: OtlpKv[] };
      scopeMetrics?: Array<{
        scope?: { name?: string };
        metrics?: Array<{
          name?: string;
          description?: string;
          unit?: string;
          gauge?: { dataPoints?: LegacyMetricPoint[] };
          sum?: { dataPoints?: LegacyMetricPoint[] };
        }>;
      }>;
    }>;
  };
  const metrics: unknown[] = [];
  for (const resourceMetric of root.resourceMetrics ?? []) {
    const resourceAttributes = legacyKvsToRecord(resourceMetric.resource?.attributes);
    if (!legacyIsJsonValue(resourceAttributes)) throw new Error('invalid resource attributes');
    for (const scopeMetric of resourceMetric.scopeMetrics ?? []) {
      for (const metric of scopeMetric.metrics ?? []) {
        const type = metric.gauge ? 'gauge' : 'sum';
        const points = metric.gauge?.dataPoints ?? metric.sum?.dataPoints ?? [];
        for (const point of points) {
          const attributes = legacyKvsToRecord(point.attributes);
          if (!legacyIsJsonValue(attributes)) throw new Error('invalid attributes');
          const projected = {
            metric_name: metric.name ?? '',
            description: metric.description ?? null,
            unit: metric.unit ?? null,
            type,
            start_time_ms:
              point.startTimeUnixNano == null ? null : unixNanoToMillis(point.startTimeUnixNano),
            time_ms: unixNanoToMillis(point.timeUnixNano),
            attributes,
            resource_attributes: resourceAttributes,
            value: numberValue(point.asDouble ?? point.asInt),
            gen_ai_metric: attributes['gen_ai.operation.name'] ? { attributes } : null,
          };
          consume(projected);
          metrics.push(projected);
        }
      }
    }
  }
  return { metrics, rejected: [] };
}

interface LegacyMetricPoint {
  attributes?: OtlpKv[];
  startTimeUnixNano?: string | number;
  timeUnixNano?: string | number;
  asDouble?: number;
  asInt?: string | number;
}

function unixNanoToMillis(value: string | number | undefined): number {
  if (value === undefined || value === null) return 0;
  const nanos = typeof value === 'number' ? BigInt(value) : BigInt(value);
  return Number(nanos / 1_000_000n);
}

function nestedOtlpArrayValue(depth: number): OtlpAnyValue {
  let value: OtlpAnyValue = { stringValue: 'leaf' };
  for (let i = 0; i < depth; i += 1) value = { arrayValue: { values: [value] } };
  return value;
}

function attr(key: string, value: unknown): OtlpKv {
  return { key, value: toOtlpAnyValue(value) };
}

function toOtlpAnyValue(value: unknown): OtlpAnyValue {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toOtlpAnyValue) } };
  if (value && typeof value === 'object') {
    return {
      kvlistValue: {
        values: Object.entries(value as Record<string, unknown>).map(([key, nested]) =>
          attr(key, nested),
        ),
      },
    };
  }
  return {};
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function consume(value: unknown): void {
  if (value === null || value === undefined) {
    sink += 1;
  } else if (typeof value === 'boolean') {
    sink += value ? 1 : 0;
  } else if (typeof value === 'number') {
    sink += value & 1;
  } else if (typeof value === 'string') {
    sink += value.length & 1;
  } else if (Array.isArray(value)) {
    sink += value.length & 1;
  } else if (typeof value === 'object') {
    sink += Object.keys(value).length & 1;
  }
}

function parseArgs(args: string[]): BenchOptions {
  const out: BenchOptions = {
    iterations: 50_000,
    decodeIterations: 5_000,
    warmup: 2_000,
    deepDepth: 20_000,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') usage();
    if (arg === '--iterations') out.iterations = positiveInt(args[++i], '--iterations');
    else if (arg.startsWith('--iterations=')) {
      out.iterations = positiveInt(arg.slice('--iterations='.length), '--iterations');
    } else if (arg === '--decode-iterations') {
      out.decodeIterations = positiveInt(args[++i], '--decode-iterations');
    } else if (arg.startsWith('--decode-iterations=')) {
      out.decodeIterations = positiveInt(
        arg.slice('--decode-iterations='.length),
        '--decode-iterations',
      );
    } else if (arg === '--warmup') {
      out.warmup = positiveInt(args[++i], '--warmup');
    } else if (arg.startsWith('--warmup=')) {
      out.warmup = positiveInt(arg.slice('--warmup='.length), '--warmup');
    } else if (arg === '--deep-depth') {
      out.deepDepth = positiveInt(args[++i], '--deep-depth');
    } else if (arg.startsWith('--deep-depth=')) {
      out.deepDepth = positiveInt(arg.slice('--deep-depth='.length), '--deep-depth');
    } else {
      throw new Error(`unknown option "${arg}"`);
    }
  }

  return out;
}

function positiveInt(value: string | undefined, name: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0)
    throw new Error(`${name} must be a positive integer`);
  return parsed;
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : `${value}${' '.repeat(width - value.length)}`;
}

function errorName(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

function usage(): never {
  console.log(`Usage:
  pnpm exec tsx scripts/benchmarks/telemetry-ingest.ts
  pnpm exec tsx scripts/benchmarks/telemetry-ingest.ts --iterations 100000 --decode-iterations 10000 --deep-depth 20000

Options:
  --iterations N          Iterations for AnyValue and decoded span microbenchmarks. Default 50000.
  --decode-iterations N   Iterations for OTLP decode benchmark. Default 5000.
  --warmup N              Warmup iterations per case. Default 2000.
  --deep-depth N          Nesting depth for pathological probes. Default 20000.`);
  process.exit(0);
}
