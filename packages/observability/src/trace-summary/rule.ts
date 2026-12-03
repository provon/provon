import type { TraceSummary } from './query-service.js';
import {
  PREDICATE_ARRAY_OPERATORS,
  PREDICATE_BOOLEAN_OPERATORS,
  PREDICATE_NULLABLE_NUMBER_OPERATORS,
  PREDICATE_NULLABLE_STRING_OPERATORS,
  PREDICATE_NULLABLE_TIMESTAMP_OPERATORS,
  PREDICATE_NUMBER_OPERATORS,
  PREDICATE_STRING_OPERATORS,
  PREDICATE_TIMESTAMP_OPERATORS,
  defaultPredicateRuleJson,
  evaluatePredicateRule,
  parsePredicateRule,
  predicateFieldDefinition,
  predicateFields,
  predicateOperatorsForField,
  validatePredicateRule,
  type PredicateFieldDefinition,
  type PredicateFieldRegistry,
  type PredicateOperator,
  type PredicateRule,
  type PredicateRuleParseResult,
  type PredicateValue,
} from '@provon/observability/trace-summary/predicate-engine';

export const TRACE_SUMMARY_RULE_SOURCE = 'trace_summary' as const;

export type TraceSummaryRule = PredicateRule;
export type TraceSummaryPredicateOperator = PredicateOperator;
export type TraceSummaryPredicateValue = PredicateValue;
export type TraceSummaryPredicateFieldDefinition = PredicateFieldDefinition;
export type TraceSummaryRuleParseResult = PredicateRuleParseResult;

export const TRACE_SUMMARY_FIELD_REGISTRY = {
  trace_id: {
    id: 'trace_id',
    label: 'Trace ID',
    type: 'string',
    operators: PREDICATE_STRING_OPERATORS,
  },
  root_span_id: {
    id: 'root_span_id',
    label: 'Root span ID',
    type: 'string',
    nullable: true,
    operators: PREDICATE_NULLABLE_STRING_OPERATORS,
  },
  root_span_name: {
    id: 'root_span_name',
    label: 'Root span name',
    type: 'string',
    operators: PREDICATE_STRING_OPERATORS,
  },
  status: {
    id: 'status',
    label: 'Status',
    type: 'string',
    operators: PREDICATE_STRING_OPERATORS,
    helper: 'Common values are OK and ERROR.',
  },
  has_error: {
    id: 'has_error',
    label: 'Has error',
    type: 'boolean',
    operators: PREDICATE_BOOLEAN_OPERATORS,
    helper: 'Derived from error_span_count > 0.',
  },
  duration_ms: {
    id: 'duration_ms',
    label: 'Duration (ms)',
    type: 'number',
    nullable: true,
    operators: PREDICATE_NULLABLE_NUMBER_OPERATORS,
  },
  span_count: {
    id: 'span_count',
    label: 'Span count',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
  },
  error_span_count: {
    id: 'error_span_count',
    label: 'Error span count',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
  },
  user_id: {
    id: 'user_id',
    label: 'User ID',
    type: 'string',
    nullable: true,
    operators: PREDICATE_NULLABLE_STRING_OPERATORS,
  },
  user_hash: {
    id: 'user_hash',
    label: 'User hash',
    type: 'string',
    nullable: true,
    operators: PREDICATE_NULLABLE_STRING_OPERATORS,
  },
  conversation_id: {
    id: 'conversation_id',
    label: 'Conversation ID',
    type: 'string',
    nullable: true,
    operators: PREDICATE_NULLABLE_STRING_OPERATORS,
  },
  environments: {
    id: 'environments',
    label: 'Environments',
    type: 'string_array',
    operators: PREDICATE_ARRAY_OPERATORS,
  },
  types: {
    id: 'types',
    label: 'Types',
    type: 'string_array',
    operators: PREDICATE_ARRAY_OPERATORS,
  },
  models: {
    id: 'models',
    label: 'Models',
    type: 'string_array',
    operators: PREDICATE_ARRAY_OPERATORS,
  },
  providers: {
    id: 'providers',
    label: 'Providers',
    type: 'string_array',
    operators: PREDICATE_ARRAY_OPERATORS,
  },
  agents: {
    id: 'agents',
    label: 'Agents',
    type: 'string_array',
    operators: PREDICATE_ARRAY_OPERATORS,
  },
  workflows: {
    id: 'workflows',
    label: 'Workflows',
    type: 'string_array',
    operators: PREDICATE_ARRAY_OPERATORS,
  },
  input_tokens: {
    id: 'input_tokens',
    label: 'Input tokens',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
  },
  output_tokens: {
    id: 'output_tokens',
    label: 'Output tokens',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
  },
  reasoning_output_tokens: {
    id: 'reasoning_output_tokens',
    label: 'Reasoning output tokens',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
  },
  cache_creation_input_tokens: {
    id: 'cache_creation_input_tokens',
    label: 'Cache creation input tokens',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
    helper: 'Provider-reported input tokens used to create prompt cache entries for this trace.',
  },
  cache_read_input_tokens: {
    id: 'cache_read_input_tokens',
    label: 'Cache read input tokens',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
    helper: 'Provider-reported input tokens read from prompt cache for this trace.',
  },
  has_cache_read: {
    id: 'has_cache_read',
    label: 'Has cache read',
    type: 'boolean',
    operators: PREDICATE_BOOLEAN_OPERATORS,
    helper: 'Derived from cache_read_input_tokens > 0.',
  },
  cache_miss: {
    id: 'cache_miss',
    label: 'Cache miss',
    type: 'boolean',
    operators: PREDICATE_BOOLEAN_OPERATORS,
    helper:
      'True when the trace has input tokens but read zero prompt cache tokens. Add input token or cache creation thresholds for higher-confidence cache miss triggers.',
  },
  cache_read_ratio: {
    id: 'cache_read_ratio',
    label: 'Cache read ratio',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
    helper:
      'Derived as cache_read_input_tokens divided by input_tokens. Ranges from 0 to 1 when input_tokens is greater than zero.',
  },
  total_tokens: {
    id: 'total_tokens',
    label: 'Total tokens',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
  },
  total_cost_usd: {
    id: 'total_cost_usd',
    label: 'Total cost (USD)',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
  },
  input_preview: {
    id: 'input_preview',
    label: 'Input preview',
    type: 'string',
    nullable: true,
    operators: PREDICATE_NULLABLE_STRING_OPERATORS,
  },
  output_preview: {
    id: 'output_preview',
    label: 'Output preview',
    type: 'string',
    nullable: true,
    operators: PREDICATE_NULLABLE_STRING_OPERATORS,
  },
  root_span_started_at: {
    id: 'root_span_started_at',
    label: 'Root span started at',
    type: 'timestamp',
    nullable: true,
    operators: PREDICATE_NULLABLE_TIMESTAMP_OPERATORS,
  },
  started_at: {
    id: 'started_at',
    label: 'Started at',
    type: 'timestamp',
    operators: PREDICATE_TIMESTAMP_OPERATORS,
  },
  finished_at: {
    id: 'finished_at',
    label: 'Finished at',
    type: 'timestamp',
    nullable: true,
    operators: PREDICATE_NULLABLE_TIMESTAMP_OPERATORS,
  },
  first_ingested_at: {
    id: 'first_ingested_at',
    label: 'First ingested at',
    type: 'timestamp',
    operators: PREDICATE_TIMESTAMP_OPERATORS,
  },
  last_ingested_at: {
    id: 'last_ingested_at',
    label: 'Last ingested at',
    type: 'timestamp',
    operators: PREDICATE_TIMESTAMP_OPERATORS,
  },
  updated_at: {
    id: 'updated_at',
    label: 'Updated at',
    type: 'timestamp',
    operators: PREDICATE_TIMESTAMP_OPERATORS,
  },
} as const satisfies PredicateFieldRegistry;

const TRACE_SUMMARY_RULE_OPTIONS = {
  source: TRACE_SUMMARY_RULE_SOURCE,
  registry: TRACE_SUMMARY_FIELD_REGISTRY,
};

export const DEFAULT_TRACE_SUMMARY_RULE_JSON = defaultPredicateRuleJson(TRACE_SUMMARY_RULE_SOURCE);

export function traceSummaryRuleFields(): TraceSummaryPredicateFieldDefinition[] {
  return predicateFields(TRACE_SUMMARY_FIELD_REGISTRY);
}

export function traceSummaryRuleFieldDefinition(
  field: string,
): TraceSummaryPredicateFieldDefinition | undefined {
  return predicateFieldDefinition(TRACE_SUMMARY_FIELD_REGISTRY, field);
}

export function traceSummaryRuleOperatorsForField(
  field: string,
): readonly TraceSummaryPredicateOperator[] {
  return predicateOperatorsForField(TRACE_SUMMARY_FIELD_REGISTRY, field);
}

export function parseTraceSummaryRule(raw: unknown): TraceSummaryRuleParseResult {
  const parsed = parsePredicateRule(raw, TRACE_SUMMARY_RULE_OPTIONS);
  if (parsed.issues.length > 0) return parsed;
  const issues = validatePredicateRule(parsed.rule, TRACE_SUMMARY_RULE_OPTIONS);
  return { ...parsed, issues };
}

export function validateTraceSummaryRule(raw: unknown): string[] {
  return validatePredicateRule(raw, TRACE_SUMMARY_RULE_OPTIONS);
}

export function evaluateTraceSummaryRule(trace: TraceSummary, raw: unknown): boolean {
  return evaluatePredicateRule(trace, raw, {
    ...TRACE_SUMMARY_RULE_OPTIONS,
    getValue: traceSummaryRuleFieldValue,
  });
}

export function traceSummaryRuleFieldValue(
  trace: TraceSummary,
  field: string,
): TraceSummaryPredicateValue | null {
  switch (field) {
    case 'trace_id':
      return trace.trace_id;
    case 'root_span_id':
      return trace.root_span_id;
    case 'root_span_name':
      return trace.root_span_name;
    case 'root_span_started_at':
      return trace.root_span_started_at;
    case 'started_at':
      return trace.started_at;
    case 'finished_at':
      return trace.finished_at;
    case 'duration_ms':
      return trace.duration_ms;
    case 'span_count':
      return trace.span_count;
    case 'error_span_count':
      return trace.error_span_count;
    case 'status':
      return trace.status;
    case 'has_error':
      return trace.error_span_count > 0;
    case 'user_id':
      return trace.user_id;
    case 'user_hash':
      return trace.user_hash;
    case 'conversation_id':
      return trace.conversation_id;
    case 'environments':
      return trace.environments;
    case 'types':
      return trace.types;
    case 'models':
      return trace.models;
    case 'providers':
      return trace.providers;
    case 'agents':
      return trace.agents;
    case 'workflows':
      return trace.workflows;
    case 'input_tokens':
      return trace.input_tokens;
    case 'output_tokens':
      return trace.output_tokens;
    case 'reasoning_output_tokens':
      return trace.reasoning_output_tokens;
    case 'cache_creation_input_tokens':
      return trace.cache_creation_input_tokens;
    case 'cache_read_input_tokens':
      return trace.cache_read_input_tokens;
    case 'has_cache_read':
      return trace.cache_read_input_tokens > 0;
    case 'cache_miss':
      return trace.input_tokens > 0 && trace.cache_read_input_tokens === 0;
    case 'cache_read_ratio':
      return trace.input_tokens > 0 ? trace.cache_read_input_tokens / trace.input_tokens : 0;
    case 'total_tokens':
      return trace.total_tokens;
    case 'total_cost_usd':
      return trace.total_cost_usd;
    case 'input_preview':
      return trace.input_preview;
    case 'output_preview':
      return trace.output_preview;
    case 'first_ingested_at':
      return trace.first_ingested_at;
    case 'last_ingested_at':
      return trace.last_ingested_at;
    case 'updated_at':
      return trace.updated_at;
    default:
      return null;
  }
}
