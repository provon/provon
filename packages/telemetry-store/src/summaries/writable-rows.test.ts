import { describe, expect, it } from 'vitest';
import { TRACE_SUMMARY_WRITABLE_COLUMNS } from './writable-rows.js';

describe('summary read model row contracts', () => {
  it('defines writable columns for every telemetry summary read model', () => {
    expect(TRACE_SUMMARY_WRITABLE_COLUMNS).toEqual([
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
    ]);
  });
});
