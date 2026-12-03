import type { EventDateString } from '../duckdb/event-date.js';

export type TelemetrySummaryStatus = 'OK' | 'ERROR' | 'UNSET';

export const TRACE_SUMMARY_WRITABLE_COLUMNS = [
  'project_id',
  'event_date',
  'trace_id',
  'root_span_id',
  'root_span_name',
  'root_span_started_at',
  'started_at',
  'finished_at',
  'duration_ms',
  'span_count',
  'error_span_count',
  'status',
  'user_id',
  'user_hash',
  'conversation_id',
  'environments',
  'types',
  'models',
  'providers',
  'agents',
  'workflows',
  'tools',
  'guardrail_hits',
  'input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'cache_creation_input_tokens',
  'cache_read_input_tokens',
  'tool_span_count',
  'total_cost_usd',
  'input_preview',
  'output_preview',
  'first_ingested_at',
  'last_ingested_at',
  'updated_at',
] as const satisfies readonly (keyof TraceSummaryWritableRow & string)[];

export interface TraceSummaryWritableRow {
  project_id: string;
  event_date: EventDateString;
  trace_id: string;
  root_span_id: string | null;
  root_span_name: string;
  root_span_started_at: number | null;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  span_count: number;
  error_span_count: number;
  status: TelemetrySummaryStatus;
  user_id: string | null;
  user_hash: string | null;
  conversation_id: string | null;
  environments: readonly string[] | null;
  types: readonly string[] | null;
  models: readonly string[] | null;
  providers: readonly string[] | null;
  agents: readonly string[] | null;
  workflows: readonly string[] | null;
  tools: readonly string[] | null;
  guardrail_hits: string;
  input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  tool_span_count: number;
  total_cost_usd: number;
  input_preview: string | null;
  output_preview: string | null;
  first_ingested_at: number;
  last_ingested_at: number;
  updated_at: number;
}
