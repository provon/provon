import { describe, expect, it } from 'vitest';
import type { TraceSummary } from './query-service.js';
import {
  evaluateTraceSummaryRule,
  parseTraceSummaryRule,
  validateTraceSummaryRule,
} from './rule.js';

const baseTrace: TraceSummary = {
  trace_id: 'trace_1',
  root_span_id: 'span_1',
  root_span_name: 'POST /chat',
  root_span_started_at: 1_700_000_000_000,
  started_at: 1_700_000_000_000,
  finished_at: 1_700_000_001_500,
  duration_ms: 1500,
  span_count: 5,
  error_span_count: 1,
  status: 'ERROR',
  user_id: 'user_1',
  user_hash: null,
  conversation_id: 'conv_1',
  environments: ['prod'],
  types: ['llm'],
  models: ['gpt-4o'],
  providers: ['openai'],
  agents: ['support-agent'],
  workflows: ['chat-workflow'],
  input_tokens: 100,
  output_tokens: 40,
  reasoning_output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  total_tokens: 140,
  total_cost_usd: 0.12,
  input_preview: 'hello',
  output_preview: 'tool failed',
  first_ingested_at: 1_700_000_001_600,
  last_ingested_at: 1_700_000_001_700,
  updated_at: 1_700_000_001_800,
};

describe('TraceSummaryRule adapter', () => {
  it('evaluates structured rules against trace summarys', () => {
    const rule = {
      version: 1,
      source: 'trace_summary',
      where: {
        all: [
          { field: 'duration_ms', op: 'gt', value: 1000 },
          { field: 'models', op: 'any_of', value: ['gpt-4o'] },
          {
            any: [
              { field: 'status', op: 'eq', value: 'ERROR' },
              { field: 'has_error', op: 'eq', value: true },
            ],
          },
        ],
      },
    };

    expect(validateTraceSummaryRule(rule)).toEqual([]);
    expect(evaluateTraceSummaryRule(baseTrace, rule)).toBe(true);
    expect(
      evaluateTraceSummaryRule(baseTrace, {
        version: 1,
        source: 'trace_summary',
        where: { all: [{ field: 'duration_ms', op: 'lt', value: 1000 }] },
      }),
    ).toBe(false);
  });

  it('evaluates prompt cache miss derived fields against trace summarys', () => {
    const missTrace: TraceSummary = {
      ...baseTrace,
      input_tokens: 10_000,
      cache_creation_input_tokens: 6_000,
      cache_read_input_tokens: 0,
    };
    const hitTrace: TraceSummary = {
      ...baseTrace,
      input_tokens: 10_000,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 7_500,
    };

    const missRule = {
      version: 1,
      source: 'trace_summary',
      where: {
        all: [
          { field: 'cache_miss', op: 'eq', value: true },
          { field: 'has_cache_read', op: 'eq', value: false },
          { field: 'input_tokens', op: 'gte', value: 8000 },
          { field: 'cache_read_ratio', op: 'lte', value: 0.01 },
          { field: 'cache_creation_input_tokens', op: 'gt', value: 0 },
          { field: 'cache_read_input_tokens', op: 'eq', value: 0 },
        ],
      },
    };

    expect(validateTraceSummaryRule(missRule)).toEqual([]);
    expect(evaluateTraceSummaryRule(missTrace, missRule)).toBe(true);
    expect(evaluateTraceSummaryRule(hitTrace, missRule)).toBe(false);
    expect(
      evaluateTraceSummaryRule(hitTrace, {
        version: 1,
        source: 'trace_summary',
        where: { all: [{ field: 'cache_read_ratio', op: 'gte', value: 0.7 }] },
      }),
    ).toBe(true);
  });

  it('rejects non-JSON trace filter strings', () => {
    const parsed = parseTraceSummaryRule('status != "OK" OR duration_ms > 1000');

    expect(parsed.issues).toEqual([expect.stringContaining('Rule must be valid JSON')]);
    expect(parsed.rule).toEqual({ version: 1, source: 'trace_summary', where: { all: [] } });
    expect(evaluateTraceSummaryRule(baseTrace, 'status != "OK" OR duration_ms > 1000')).toBe(false);
  });
});
