import { describe, expect, it } from 'vitest';
import { OTelSpanSchema } from '@provon/telemetry-schema';
import { spanUsageBreakdownRows, spanUsageInfo } from './span-display';

describe('span usage display', () => {
  it('builds the hover breakdown from normalized usage and cost attributes', () => {
    const usage = spanUsageInfo(
      OTelSpanSchema.parse({
        trace_id: 'trace_1',
        span_id: 'span_1',
        name: 'chat completion',
        start_ms: 1_000,
        end_ms: 2_500,
        attributes: {
          'gen_ai.usage.input_tokens': 80,
          'gen_ai.usage.output_tokens': 20,
          'gen_ai.usage.cache_read.input_tokens': 60,
          'gen_ai.usage.reasoning.output_tokens': 5,
          'gen_ai.cost.input.usd': 0.03,
          'gen_ai.cost.output.usd': 0.009,
          'gen_ai.cost.cache_read.input.usd': 0.004,
          'gen_ai.cost.reasoning_output.usd': 0.001,
          'gen_ai.cost.total.usd': 0.044,
        },
      }),
    );

    expect(usage).toMatchObject({
      inputTokens: 80,
      outputTokens: 20,
      totalTokens: 100,
      cacheReadInputTokens: 60,
      reasoningOutputTokens: 5,
      inputCostUsd: 0.03,
      outputCostUsd: 0.009,
      cacheReadInputCostUsd: 0.004,
      reasoningOutputCostUsd: 0.001,
      costUsd: 0.044,
    });
    expect(spanUsageBreakdownRows(usage)).toEqual([
      {
        id: 'input',
        label: 'Input',
        nested: false,
        percentage: 80,
        tokens: 80,
        costUsd: 0.03,
      },
      {
        id: 'cache-read',
        label: 'Cache read',
        nested: true,
        percentage: null,
        tokens: 60,
        costUsd: 0.004,
      },
      {
        id: 'output',
        label: 'Output',
        nested: false,
        percentage: 20,
        tokens: 20,
        costUsd: 0.009,
      },
      {
        id: 'reasoning',
        label: 'Reasoning',
        nested: true,
        percentage: null,
        tokens: 5,
        costUsd: 0.001,
      },
      {
        id: 'total',
        label: 'Total',
        nested: false,
        percentage: 100,
        tokens: 100,
        costUsd: 0.044,
      },
    ]);
  });

  it('derives total cost when only attributed cost buckets are present', () => {
    const usage = spanUsageInfo(
      OTelSpanSchema.parse({
        trace_id: 'trace_1',
        span_id: 'span_1',
        name: 'chat completion',
        start_ms: 1_000,
        end_ms: 2_500,
        attributes: {
          'gen_ai.cost.input.usd': 0.002,
          'gen_ai.cost.output.usd': 0.003,
        },
      }),
    );

    expect(usage.costUsd).toBe(0.005);
    expect(spanUsageBreakdownRows(usage).at(-1)).toMatchObject({
      id: 'total',
      costUsd: 0.005,
    });
  });
});
