import { describe, expect, it } from 'vitest';
import { OTelSpanSchema, type OTelSpan } from '@provon/telemetry-schema';
import { buildTraceSummary, buildTraceSummaries } from './projection.js';

function span(partial: Partial<OTelSpan> & { trace_id: string; span_id: string }): OTelSpan {
  return OTelSpanSchema.parse({
    name: 'test',
    start_ms: 0,
    end_ms: 1,
    ...partial,
  });
}

describe('buildTraceSummary', () => {
  it('returns null for empty spans', () => {
    expect(buildTraceSummary({ spans: [] })).toBeNull();
  });

  it('returns null when all spans are workflow runtime scaffolding', () => {
    expect(
      buildTraceSummary({
        spans: [span({ trace_id: 't1', span_id: 'a', scope_name: 'provon.workflow' })],
      }),
    ).toBeNull();
  });

  it('derives root span from parent hierarchy', () => {
    const summary = buildTraceSummary({
      spans: [
        span({
          trace_id: 't1',
          span_id: 'child',
          parent_span_id: 'root',
          start_ms: 10,
          end_ms: 20,
        }),
        span({ trace_id: 't1', span_id: 'root', parent_span_id: null, start_ms: 5, end_ms: 25 }),
      ],
    });
    expect(summary).toMatchObject({
      trace_id: 't1',
      root_span_id: 'root',
      root_span_name: 'test',
      root_span_started_at: 5,
      started_at: 5,
      finished_at: 25,
      duration_ms: 20,
      span_count: 2,
    });
  });

  it('aggregates tokens, cost, and status', () => {
    const summary = buildTraceSummary({
      spans: [
        span({
          trace_id: 't1',
          span_id: 'a',
          status: 'OK',
          attributes: {
            'gen_ai.usage.input_tokens': 2,
            'gen_ai.usage.output_tokens': 3,
            'gen_ai.usage.reasoning.output_tokens': 1,
            'gen_ai.usage.cache_creation.input_tokens': 4,
            'gen_ai.usage.cache_read.input_tokens': 5,
            'gen_ai.cost.total_cost_usd': 0.001,
          },
        }),
        span({
          trace_id: 't1',
          span_id: 'b',
          status: 'ERROR',
          attributes: {
            'error.type': 'rate_limit',
            'gen_ai.usage.input_tokens': 1,
            'gen_ai.usage.output_tokens': 1,
            'gen_ai.cost.total_cost_usd': 0.002,
          },
        }),
      ],
    });
    expect(summary).toMatchObject({
      status: 'ERROR',
      span_count: 2,
      error_span_count: 1,
      input_tokens: 3,
      output_tokens: 4,
      reasoning_output_tokens: 1,
      cache_creation_input_tokens: 4,
      cache_read_input_tokens: 5,
      total_tokens: 7,
      total_cost_usd: 0.003,
    });
  });

  it('collects distinct dimensions with defaults', () => {
    const summary = buildTraceSummary({
      spans: [
        span({
          trace_id: 't1',
          span_id: 'a',
          user_id: 'u1',
          conversation_id: 'c1',
          attributes: {
            'deployment.environment.name': 'prod',
            'gen_ai.operation.name': 'chat',
            'gen_ai.provider.name': 'openai',
            'gen_ai.request.model': 'gpt-4o',
            'gen_ai.agent.name': 'agent-a',
            'gen_ai.workflow.name': 'wf-a',
          },
        }),
        span({
          trace_id: 't1',
          span_id: 'b',
          user_id: null,
          conversation_id: null,
          attributes: {
            'gen_ai.response.model': 'gpt-4o-mini',
            'gen_ai.provider.name': 'openai',
          },
        }),
      ],
    });
    expect(summary).toMatchObject({
      user_id: 'u1',
      conversation_id: 'c1',
      environments: ['prod', 'default'],
      types: ['inference'],
      models: ['gpt-4o', 'gpt-4o-mini'],
      providers: ['openai'],
      agents: ['agent-a'],
      workflows: ['wf-a'],
    });
  });

  it('uses custom ingestion timestamps when provided', () => {
    const summary = buildTraceSummary({
      spans: [
        span({ trace_id: 't1', span_id: 'a', start_ms: 100, end_ms: 200 }),
        span({ trace_id: 't1', span_id: 'b', start_ms: 150, end_ms: 250 }),
      ],
      ingestedAtMs: () => 1000,
    });
    expect(summary).toMatchObject({
      first_ingested_at: 1000,
      last_ingested_at: 1000,
      updated_at: 1000,
    });
  });

  it('tolerates inverted timestamps (end < start) using least/greatest bounds', () => {
    // All spans have end < start. The old min(start)/max(end) formula would
    // yield max(end) < min(start) and return NULL duration. least/greatest
    // across both columns recovers the true window [100, 300].
    const summary = buildTraceSummary({
      spans: [
        span({ trace_id: 't1', span_id: 'a', start_ms: 200, end_ms: 100 }),
        span({ trace_id: 't1', span_id: 'b', start_ms: 300, end_ms: 150 }),
      ],
    });
    expect(summary).toMatchObject({
      started_at: 100,
      finished_at: 300,
      duration_ms: 200,
    });
  });

  it('extends upper bound from a span whose start is later than every end', () => {
    // span B starts at 600 but ends at 550 (inverted). The old formula would
    // cap finished_at at max(end)=500, missing the 600 start.
    const summary = buildTraceSummary({
      spans: [
        span({ trace_id: 't1', span_id: 'a', start_ms: 100, end_ms: 500 }),
        span({ trace_id: 't1', span_id: 'b', start_ms: 600, end_ms: 550 }),
      ],
    });
    expect(summary).toMatchObject({
      started_at: 100,
      finished_at: 600,
      duration_ms: 500,
    });
  });
});

describe('buildTraceSummaries', () => {
  it('groups spans by trace_id', () => {
    const summaries = buildTraceSummaries({
      spans: [
        span({ trace_id: 't1', span_id: 'a' }),
        span({ trace_id: 't2', span_id: 'b' }),
        span({ trace_id: 't1', span_id: 'c' }),
      ],
    });
    expect(summaries).toHaveLength(2);
    expect(new Set(summaries.map((s) => s.trace_id))).toEqual(new Set(['t1', 't2']));
    const t1 = summaries.find((s) => s.trace_id === 't1');
    expect(t1?.span_count).toBe(2);
  });
});
