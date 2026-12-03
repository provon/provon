/**
 * @provon/telemetry-schema — OTel projections persisted after OTLP ingest.
 *
 * These schemas are projections of OTLP, not a 1:1 mirror. Provon keeps the
 * fields consumed by the ingest, storage, and workspace query views, then
 * preserves OTel User and GenAI semantic-convention fields as structured
 * application projections.
 *
 * OTLP sends timestamps as Unix nanoseconds, but Provon normalizes them at
 * ingest time to Unix milliseconds. Milliseconds fit safely in JavaScript
 * numbers today and match the precision used by the rest of the application.
 *
 * Built with the tree-shakable `zod/mini` functional API (functions instead of
 * chainable methods) so the Cloudflare Worker bundle does not pull in zod's
 * full classic namespace, locale set, or JSON-Schema conversion code.
 */
import * as z from 'zod/mini';
import './zod-mini-locale.js';
import { isJsonValue, utf8ByteLength, type JsonValue } from './json.js';

const JsonValueSchema: z.ZodMiniType<JsonValue, unknown> = z.custom<JsonValue, unknown>(
  (value) => isJsonValue(value),
  {
    message: 'expected bounded JSON value',
  },
);

/** zod/mini has no dedicated `finite` number check; Number.isFinite is its definition. */
const finiteNumber = z.refine<number>(Number.isFinite, 'Expected finite number');

const UnixMillisSchema = z
  .int()
  .check(z.nonnegative(), z.refine(Number.isSafeInteger, 'expected safe Unix millisecond integer'));

export const SpanStatusCodeSchema = z.enum(['UNSET', 'OK', 'ERROR']);
export type SpanStatusCode = z.infer<typeof SpanStatusCodeSchema>;

export const SpanKindSchema = z.enum([
  'UNSPECIFIED',
  'INTERNAL',
  'SERVER',
  'CLIENT',
  'PRODUCER',
  'CONSUMER',
]);
export type SpanKind = z.infer<typeof SpanKindSchema>;

export const OTelUserSchema = z.strictObject({
  id: z.nullable(z.string()),
  email: z.nullable(z.string()),
  full_name: z.nullable(z.string()),
  hash: z.nullable(z.string()),
  name: z.nullable(z.string()),
  roles: z.nullable(z.array(z.string())),
});
export type OTelUser = z.infer<typeof OTelUserSchema>;

export const GenAISpanTypeSchema = z.enum([
  'inference',
  'embeddings',
  'retrieval',
  'execute_tool',
  'create_agent',
  'invoke_agent',
  'invoke_workflow',
]);
export type GenAISpanType = z.infer<typeof GenAISpanTypeSchema>;

export const GenAIRequestSchema = z.strictObject({
  choice_count: z.nullable(z.int()),
  model: z.nullable(z.string()),
  seed: z.nullable(z.int()),
  stream: z.nullable(z.boolean()),
  frequency_penalty: z.nullable(z.number()),
  max_tokens: z.nullable(z.int()),
  presence_penalty: z.nullable(z.number()),
  stop_sequences: z.nullable(z.array(z.string())),
  temperature: z.nullable(z.number()),
  top_k: z.nullable(z.number()),
  top_p: z.nullable(z.number()),
  encoding_formats: z.nullable(z.array(z.string())),
});
export type GenAIRequest = z.infer<typeof GenAIRequestSchema>;

export const GenAIResponseSchema = z.strictObject({
  finish_reasons: z.nullable(z.array(z.string())),
  id: z.nullable(z.string()),
  model: z.nullable(z.string()),
  time_to_first_chunk: z.nullable(z.number()),
});
export type GenAIResponse = z.infer<typeof GenAIResponseSchema>;

export const GenAIUsageSchema = z.strictObject({
  cache_creation_input_tokens: z.nullable(z.int()),
  cache_read_input_tokens: z.nullable(z.int()),
  input_tokens: z.nullable(z.int()),
  output_tokens: z.nullable(z.int()),
  reasoning_output_tokens: z.nullable(z.int()),
});
export type GenAIUsage = z.infer<typeof GenAIUsageSchema>;

export const GenAICostSchema = z.strictObject({
  input_cost_usd: z._default(z.nullable(z.number()), null),
  output_cost_usd: z._default(z.nullable(z.number()), null),
  reasoning_output_cost_usd: z._default(z.nullable(z.number()), null),
  cache_creation_input_cost_usd: z._default(z.nullable(z.number()), null),
  cache_read_input_cost_usd: z._default(z.nullable(z.number()), null),
  total_cost_usd: z._default(z.nullable(z.number()), null),
  cost_details: z._default(z.record(z.string(), z.number()), {}),
  model_price_id: z._default(z.nullable(z.string()), null),
  matched_model_name: z._default(z.nullable(z.string()), null),
  pricing_tier_id: z._default(z.nullable(z.string()), null),
  pricing_tier_name: z._default(z.nullable(z.string()), null),
  pricing_source: z._default(z.enum(['default', 'custom', 'provided', 'unmatched']), 'unmatched'),
});
export type GenAICost = z.infer<typeof GenAICostSchema>;

export const GenAIServerSchema = z.strictObject({
  address: z.nullable(z.string()),
  port: z.nullable(z.int()),
});
export type GenAIServer = z.infer<typeof GenAIServerSchema>;

export const GenAIEmbeddingsSchema = z.strictObject({
  dimension_count: z.nullable(z.int()),
});
export type GenAIEmbeddings = z.infer<typeof GenAIEmbeddingsSchema>;

export const GenAIRetrievalSchema = z.strictObject({
  data_source_id: z.nullable(z.string()),
  documents: z.nullable(JsonValueSchema),
  query_text: z.nullable(z.string()),
});
export type GenAIRetrieval = z.infer<typeof GenAIRetrievalSchema>;

export const GenAIToolSchema = z.strictObject({
  name: z.nullable(z.string()),
  call_id: z.nullable(z.string()),
  description: z.nullable(z.string()),
  type: z.nullable(z.string()),
  call_arguments: z.nullable(JsonValueSchema),
  call_result: z.nullable(JsonValueSchema),
});
export type GenAITool = z.infer<typeof GenAIToolSchema>;

export const GenAIContentSchema = z.strictObject({
  input_messages: z.nullable(JsonValueSchema),
  output_messages: z.nullable(JsonValueSchema),
  system_instructions: z.nullable(JsonValueSchema),
  tool_definitions: z.nullable(JsonValueSchema),
});
export type GenAIContent = z.infer<typeof GenAIContentSchema>;

export const GenAIAgentSchema = z.strictObject({
  id: z.nullable(z.string()),
  name: z.nullable(z.string()),
  version: z.nullable(z.string()),
  description: z.nullable(z.string()),
});
export type GenAIAgent = z.infer<typeof GenAIAgentSchema>;

export const GenAIWorkflowSchema = z.strictObject({
  name: z.nullable(z.string()),
});
export type GenAIWorkflow = z.infer<typeof GenAIWorkflowSchema>;

export const GenAISpanSemanticsSchema = z.strictObject({
  span_type: GenAISpanTypeSchema,
  operation_name: z.nullable(z.string()),
  provider_name: z.nullable(z.string()),
  error_type: z.nullable(z.string()),
  conversation_id: z.nullable(z.string()),
  output_type: z.nullable(z.string()),
  request: GenAIRequestSchema,
  response: GenAIResponseSchema,
  usage: GenAIUsageSchema,
  cost: z.prefault(GenAICostSchema, {}),
  server: GenAIServerSchema,
  embeddings: GenAIEmbeddingsSchema,
  retrieval: GenAIRetrievalSchema,
  tool: GenAIToolSchema,
  content: GenAIContentSchema,
  agent: GenAIAgentSchema,
  workflow: GenAIWorkflowSchema,
});
export type GenAISpanSemantics = z.infer<typeof GenAISpanSemanticsSchema>;

/**
 * Attribute values: OTLP allows primitive values, arrays, and kv-lists. GenAI
 * semantic conventions use structured `any` values for messages, tool
 * definitions, tool arguments/results, and retrieved documents, so Provon keeps
 * the full JSON-friendly shape instead of flattening objects away.
 */
export const AttributeValueSchema = JsonValueSchema;
export type AttributeValue = z.infer<typeof AttributeValueSchema>;

export const SpanEventSchema = z.strictObject({
  name: z.string(),
  time_ms: UnixMillisSchema,
  attributes: z._default(z.record(z.string(), AttributeValueSchema), {}),
});
export type SpanEvent = z.infer<typeof SpanEventSchema>;

export const GenAIEvaluationResultSchema = z.strictObject({
  name: z.nullable(z.string()),
  error_type: z.nullable(z.string()),
  score_label: z.nullable(z.string()),
  score_value: z.nullable(z.number()),
  explanation: z.nullable(z.string()),
  response_id: z.nullable(z.string()),
});
export const GenAIEventSemanticsSchema = z.strictObject({
  event_name: z.string(),
  inference: z.nullable(GenAISpanSemanticsSchema),
  evaluation: z.nullable(GenAIEvaluationResultSchema),
});
export type GenAIEventSemantics = z.infer<typeof GenAIEventSemanticsSchema>;

export interface OTelSpanLimits {
  maxAttributes: number;
  maxResourceAttributes: number;
  maxEvents: number;
  maxEventAttributes: number;
  maxTotalNodes: number;
  maxTotalStringBytes: number;
}

export const DEFAULT_OTEL_SPAN_LIMITS: OTelSpanLimits = {
  maxAttributes: 512,
  maxResourceAttributes: 256,
  maxEvents: 256,
  maxEventAttributes: 128,
  maxTotalNodes: 32_768,
  maxTotalStringBytes: 4 * 1024 * 1024,
};

export const OTelLogRecordSchema = z.strictObject({
  trace_id: z._default(z.nullable(z.string().check(z.minLength(1))), null),
  span_id: z._default(z.nullable(z.string().check(z.minLength(1))), null),
  time_ms: UnixMillisSchema,
  observed_time_ms: z._default(z.nullable(UnixMillisSchema), null),
  severity_text: z._default(z.nullable(z.string()), null),
  body: z._default(z.nullable(JsonValueSchema), null),
  attributes: z._default(z.record(z.string(), AttributeValueSchema), {}),
  resource_attributes: z._default(z.record(z.string(), AttributeValueSchema), {}),
  scope_name: z._default(z.nullable(z.string()), null),
  event_name: z._default(z.nullable(z.string()), null),
  gen_ai_event: z.optional(z.nullable(GenAIEventSemanticsSchema)),
});
export type OTelLogRecord = z.infer<typeof OTelLogRecordSchema>;
export type OTelLogRecordInput = z.input<typeof OTelLogRecordSchema>;

export const GenAIMetricSemanticsSchema = z.strictObject({
  metric_name: z.string(),
  operation_name: z.nullable(z.string()),
  provider_name: z.nullable(z.string()),
  token_type: z.nullable(z.string()),
  request_model: z.nullable(z.string()),
  response_model: z.nullable(z.string()),
  error_type: z.nullable(z.string()),
  server: GenAIServerSchema,
});
export type GenAIMetricSemantics = z.infer<typeof GenAIMetricSemanticsSchema>;

const Int64DecimalStringSchema = z.string().check(
  z.regex(/^(?:0|-[1-9]\d*|[1-9]\d*)$/, 'expected a decimal int64 string'),
  z.refine((value) => {
    const parsed = BigInt(value);
    return (
      parsed >= -(1n << 63n) &&
      parsed <= (1n << 63n) - 1n &&
      (parsed < BigInt(Number.MIN_SAFE_INTEGER) || parsed > BigInt(Number.MAX_SAFE_INTEGER))
    );
  }, 'safe int64 values must be represented as numbers'),
);

const UInt64DecimalStringSchema = z.string().check(
  z.regex(/^(?:0|[1-9]\d*)$/, 'expected a decimal uint64 string'),
  z.refine((value) => {
    const parsed = BigInt(value);
    return parsed <= (1n << 64n) - 1n && parsed > BigInt(Number.MAX_SAFE_INTEGER);
  }, 'safe uint64 values must be represented as numbers'),
);

/** Safe integers are numbers; larger OTLP int64 values remain decimal strings. */
export const OTelInt64Schema = z.union([
  z.int().check(z.refine(Number.isSafeInteger, 'expected safe int64 number')),
  Int64DecimalStringSchema,
]);
export type OTelInt64 = z.infer<typeof OTelInt64Schema>;

export const OTelUInt64Schema = z.union([
  z.int().check(z.nonnegative(), z.refine(Number.isSafeInteger, 'expected safe uint64 number')),
  UInt64DecimalStringSchema,
]);
export type OTelUInt64 = z.infer<typeof OTelUInt64Schema>;

export const MetricAggregationTemporalitySchema = z.enum(['UNSPECIFIED', 'DELTA', 'CUMULATIVE']);
export type MetricAggregationTemporality = z.infer<typeof MetricAggregationTemporalitySchema>;

const MetricNumberValueSchema = z.union([z.number().check(finiteNumber), Int64DecimalStringSchema]);
const MetricExemplarsSchema = z._default(z.nullable(JsonValueSchema), null);
const MetricPointCommonShape = {
  metric_name: z.string().check(z.minLength(1)),
  description: z._default(z.nullable(z.string()), null),
  unit: z._default(z.nullable(z.string()), null),
  start_time_ms: z._default(z.nullable(UnixMillisSchema), null),
  time_ms: UnixMillisSchema,
  attributes: z._default(z.record(z.string(), AttributeValueSchema), {}),
  resource_attributes: z._default(z.record(z.string(), AttributeValueSchema), {}),
  scope_name: z._default(z.nullable(z.string()), null),
  gen_ai_metric: z.optional(z.nullable(GenAIMetricSemanticsSchema)),
};
const MetricAggregateShape = {
  count: OTelUInt64Schema,
  sum: z._default(z.nullable(z.number().check(finiteNumber)), null),
  min: z._default(z.nullable(z.number().check(finiteNumber)), null),
  max: z._default(z.nullable(z.number().check(finiteNumber)), null),
};
const MetricHistogramBucketsSchema = z.strictObject({
  offset: z.int(),
  bucket_counts: z.array(OTelUInt64Schema),
});
const MetricQuantileValueSchema = z.strictObject({
  quantile: z.number().check(finiteNumber, z.gte(0), z.lte(1)),
  value: z.number().check(finiteNumber),
});

const OTelGaugeMetricPointSchema = z.strictObject({
  ...MetricPointCommonShape,
  type: z.literal('gauge'),
  value: MetricNumberValueSchema,
  exemplars: MetricExemplarsSchema,
});
const OTelSumMetricPointSchema = z.strictObject({
  ...MetricPointCommonShape,
  type: z.literal('sum'),
  value: MetricNumberValueSchema,
  aggregation_temporality: MetricAggregationTemporalitySchema,
  is_monotonic: z.boolean(),
  exemplars: MetricExemplarsSchema,
});
const OTelHistogramMetricPointSchema = z.strictObject({
  ...MetricPointCommonShape,
  ...MetricAggregateShape,
  type: z.literal('histogram'),
  aggregation_temporality: MetricAggregationTemporalitySchema,
  bucket_counts: z.array(OTelUInt64Schema),
  explicit_bounds: z.array(z.number().check(finiteNumber)),
  exemplars: MetricExemplarsSchema,
});
const OTelExponentialHistogramMetricPointSchema = z.strictObject({
  ...MetricPointCommonShape,
  ...MetricAggregateShape,
  type: z.literal('exponential_histogram'),
  aggregation_temporality: MetricAggregationTemporalitySchema,
  scale: z.int(),
  zero_count: OTelUInt64Schema,
  zero_threshold: z.number().check(finiteNumber),
  positive: z.nullable(MetricHistogramBucketsSchema),
  negative: z.nullable(MetricHistogramBucketsSchema),
  exemplars: MetricExemplarsSchema,
});
const OTelSummaryMetricPointSchema = z.strictObject({
  ...MetricPointCommonShape,
  type: z.literal('summary'),
  count: OTelUInt64Schema,
  sum: z._default(z.nullable(z.number().check(finiteNumber)), null),
  quantile_values: z.array(MetricQuantileValueSchema),
});

export const OTelMetricPointSchema = z.discriminatedUnion('type', [
  OTelGaugeMetricPointSchema,
  OTelSumMetricPointSchema,
  OTelHistogramMetricPointSchema,
  OTelExponentialHistogramMetricPointSchema,
  OTelSummaryMetricPointSchema,
]);
export type OTelMetricPoint = z.infer<typeof OTelMetricPointSchema>;
export type OTelMetricPointInput = z.input<typeof OTelMetricPointSchema>;

export const OTelSpanSchema = z
  .strictObject({
    user_id: z._default(z.nullable(z.string().check(z.minLength(1))), null),
    conversation_id: z._default(z.nullable(z.string().check(z.minLength(1))), null),
    trace_id: z.string().check(z.minLength(1)),
    span_id: z.string().check(z.minLength(1)),
    parent_span_id: z._default(z.nullable(z.string()), null),
    name: z.string(),
    kind: z._default(SpanKindSchema, 'INTERNAL'),
    start_ms: UnixMillisSchema,
    end_ms: UnixMillisSchema,
    status: z._default(SpanStatusCodeSchema, 'UNSET'),
    attributes: z._default(z.record(z.string(), AttributeValueSchema), {}),
    resource_attributes: z._default(z.record(z.string(), AttributeValueSchema), {}),
    scope_name: z._default(z.nullable(z.string()), null),
    events: z._default(z.array(SpanEventSchema), []),
    user: z.optional(z.nullable(OTelUserSchema)),
    gen_ai: z.optional(z.nullable(GenAISpanSemanticsSchema)),
  })
  .check(
    z.superRefine((span, ctx) => {
      const issue = otelSpanBudgetIssue(span);
      if (issue) ctx.addIssue({ code: 'custom', message: issue });
    }),
  );
export type OTelSpan = z.infer<typeof OTelSpanSchema>;
export type OTelSpanInput = z.input<typeof OTelSpanSchema>;

export function otelSpanBudgetIssue(
  span: unknown,
  limits: OTelSpanLimits = DEFAULT_OTEL_SPAN_LIMITS,
): string | null {
  if (!span || typeof span !== 'object' || Array.isArray(span)) return 'span must be an object';
  const record = span as Record<string, unknown>;
  const attributes = record['attributes'];
  const resourceAttributes = record['resource_attributes'];
  const events = record['events'];
  const attributeCount = recordSize(attributes);
  if (attributeCount > limits.maxAttributes) {
    return `span attribute count exceeds ${limits.maxAttributes}`;
  }
  const resourceAttributeCount = recordSize(resourceAttributes);
  if (resourceAttributeCount > limits.maxResourceAttributes) {
    return `span resource attribute count exceeds ${limits.maxResourceAttributes}`;
  }
  if (Array.isArray(events)) {
    if (events.length > limits.maxEvents) return `span event count exceeds ${limits.maxEvents}`;
    for (const event of events) {
      if (!event || typeof event !== 'object' || Array.isArray(event)) continue;
      const eventAttributeCount = recordSize((event as Record<string, unknown>)['attributes']);
      if (eventAttributeCount > limits.maxEventAttributes) {
        return `span event attribute count exceeds ${limits.maxEventAttributes}`;
      }
    }
  }

  const stack: unknown[] = [span];
  let nodes = 0;
  let totalStringBytes = 0;
  while (stack.length > 0) {
    const value = stack.pop();
    nodes += 1;
    if (nodes > limits.maxTotalNodes) {
      return `span total node count exceeds ${limits.maxTotalNodes}`;
    }
    if (typeof value === 'string') {
      totalStringBytes += utf8ByteLength(value);
    } else if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index -= 1) stack.push(value[index]);
    } else if (value && typeof value === 'object') {
      for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        totalStringBytes += utf8ByteLength(key);
        stack.push(nested);
      }
    }
    if (totalStringBytes > limits.maxTotalStringBytes) {
      return `span total string bytes exceeds ${limits.maxTotalStringBytes}`;
    }
  }
  return null;
}

function recordSize(value: unknown): number {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.keys(value).length
    : 0;
}
