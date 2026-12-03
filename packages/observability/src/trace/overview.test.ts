import { describe, expect, it } from 'vitest';
import { OTelSpanSchema } from '@provon/telemetry-schema';
import { buildTraceSpanSummaries } from './overview.js';

describe('buildTraceSpanSummaries', () => {
  it('projects token and attributed cost breakdowns for trace hover summaries', () => {
    const span = OTelSpanSchema.parse({
      trace_id: 'trace_1',
      span_id: 'span_1',
      name: 'chat completion',
      start_ms: 1_000,
      end_ms: 2_000,
      attributes: {
        'gen_ai.usage.input_tokens': 120,
        'gen_ai.usage.output_tokens': 30,
        'gen_ai.usage.cache_read.input_tokens': 80,
        'gen_ai.cost.input.usd': 0.012,
        'gen_ai.cost.output.usd': 0.006,
        'gen_ai.cost.cache_read.input.usd': 0.002,
        'gen_ai.cost.total.usd': 0.02,
      },
    });

    expect(buildTraceSpanSummaries([span])[0]).toMatchObject({
      inputTokens: 120,
      outputTokens: 30,
      cacheReadInputTokens: 80,
      inputCostUsd: 0.012,
      outputCostUsd: 0.006,
      cacheReadInputCostUsd: 0.002,
      totalCostUsd: 0.02,
    });
  });

  it('never embeds input/output payloads in tree span summaries', () => {
    const span = OTelSpanSchema.parse({
      trace_id: 'trace_1',
      span_id: 'span_1',
      name: 'chat completion',
      start_ms: 1_000,
      end_ms: 2_000,
      attributes: {
        input: 'x'.repeat(100_000),
        output: { role: 'assistant', content: 'y'.repeat(100_000) },
        'gen_ai.input.messages': [{ role: 'user', content: 'z'.repeat(100_000) }],
      },
    });

    const [summary] = buildTraceSpanSummaries([span]);
    expect(summary).not.toHaveProperty('inputPreview');
    expect(summary).not.toHaveProperty('outputPreview');
    expect(JSON.stringify(summary)?.length).toBeLessThan(2_000);
  });
});
