import {
  genAIEventSemanticsFromLog,
  genAIMetricSemanticsFromMetric,
  genAISemanticsFromAttributes,
  OTelLogRecordSchema,
  OTelMetricPointSchema,
  OTelSpanSchema,
  userSemanticsFromAttributes,
  type AttributeSemanticsOptions,
  type OTelLogRecord,
  type OTelLogRecordInput,
  type OTelMetricPoint,
  type OTelMetricPointInput,
  type OTelSpan,
  type OTelSpanInput,
} from '@provon/telemetry-schema';

const CONVERSATION_ID_ATTRIBUTE_KEYS = [
  'conversation.id',
  'conversation_id',
  'gen_ai.conversation.id',
  'provon.conversation_id',
  'thread.id',
  'thread_id',
] as const;

const TRUSTED_ATTRIBUTE_SEMANTICS: AttributeSemanticsOptions = { trustedJsonValues: true };

export function conversationIdFromAttributes(attributes: Record<string, unknown>): string | null {
  return firstStringAttr(attributes, CONVERSATION_ID_ATTRIBUTE_KEYS);
}

export function normalizeTelemetrySpan(span: OTelSpanInput): OTelSpan {
  const parsed = OTelSpanSchema.parse(span);
  return normalizeParsedTelemetrySpan(parsed, TRUSTED_ATTRIBUTE_SEMANTICS);
}

function normalizeParsedTelemetrySpan(
  parsed: OTelSpan,
  semanticsOptions?: AttributeSemanticsOptions,
): OTelSpan {
  const user = parsed.user ?? userSemanticsFromAttributes(parsed.attributes, semanticsOptions);
  const genAI = parsed.gen_ai ?? genAISemanticsFromAttributes(parsed.attributes, semanticsOptions);
  return {
    ...parsed,
    user_id: parsed.user_id ?? user?.id ?? null,
    conversation_id:
      parsed.conversation_id ??
      genAI?.conversation_id ??
      conversationIdFromAttributes(parsed.attributes),
    user,
    gen_ai: genAI,
  };
}

export function normalizeTelemetryLog(log: OTelLogRecordInput): OTelLogRecord {
  const parsed = OTelLogRecordSchema.parse(log);
  return normalizeParsedTelemetryLog(parsed, TRUSTED_ATTRIBUTE_SEMANTICS);
}

function normalizeParsedTelemetryLog(
  parsed: OTelLogRecord,
  semanticsOptions?: AttributeSemanticsOptions,
): OTelLogRecord {
  return {
    ...parsed,
    gen_ai_event:
      parsed.gen_ai_event ??
      genAIEventSemanticsFromLog(parsed.event_name, parsed.attributes, semanticsOptions),
  };
}

export function normalizeTelemetryMetric(metric: OTelMetricPointInput): OTelMetricPoint {
  const parsed = OTelMetricPointSchema.parse(metric);
  return normalizeParsedTelemetryMetric(parsed);
}

function normalizeParsedTelemetryMetric(parsed: OTelMetricPoint): OTelMetricPoint {
  return {
    ...parsed,
    gen_ai_metric:
      parsed.gen_ai_metric ?? genAIMetricSemanticsFromMetric(parsed.metric_name, parsed.attributes),
  };
}

function firstStringAttr(
  attributes: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}
