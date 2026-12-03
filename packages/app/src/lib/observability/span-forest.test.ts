import { describe, expect, it } from 'vitest';
import type { TraceSpanSummary } from '@provon/observability/trace/overview';
import { buildSummaryForest, forestSignature, spanSummaryKey } from './span-forest';

function summary(
  partial: Partial<TraceSpanSummary> & { traceId: string; spanId: string },
): TraceSpanSummary {
  return {
    parentSpanId: null,
    name: partial.spanId,
    kind: 'INTERNAL',
    startMs: 0,
    endMs: 1,
    status: 'OK',
    inputCostUsd: null,
    outputCostUsd: null,
    reasoningOutputCostUsd: null,
    cacheCreationInputCostUsd: null,
    cacheReadInputCostUsd: null,
    totalCostUsd: null,
    inputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    cacheCreationInputTokens: null,
    cacheReadInputTokens: null,
    environment: null,
    modelId: null,
    providerName: null,
    spanType: null,
    userId: null,
    conversationId: null,
    ...partial,
  };
}

describe('buildSummaryForest', () => {
  it('nests children under parents within the same trace and roots orphans', () => {
    const forest = buildSummaryForest([
      summary({ traceId: 't1', spanId: 'child', parentSpanId: 'root', startMs: 2 }),
      summary({ traceId: 't1', spanId: 'root', startMs: 1 }),
      summary({ traceId: 't2', spanId: 'other-root', startMs: 3 }),
    ]);
    expect(forest.roots.map((node) => spanSummaryKey(node.summary))).toEqual([
      't1:root',
      't2:other-root',
    ]);
    expect(forest.roots[0]?.children.map((node) => node.summary.spanId)).toEqual(['child']);
  });

  it('does not nest across traces on a colliding parent span id', () => {
    const forest = buildSummaryForest([
      summary({ traceId: 't1', spanId: 'a', startMs: 1 }),
      summary({ traceId: 't2', spanId: 'b', parentSpanId: 'a', startMs: 2 }),
    ]);
    expect(forest.roots.map((node) => node.summary.traceId)).toEqual(['t1', 't2']);
  });
});

describe('forestSignature', () => {
  it('changes when the stream or roots change but is stable otherwise', () => {
    const a = [summary({ traceId: 't1', spanId: 'r' })];
    const same = [summary({ traceId: 't1', spanId: 'r' })];
    const otherStream = [summary({ traceId: 't2', spanId: 'r' })];
    expect(forestSignature('conv', a)).toBe(forestSignature('conv', same));
    expect(forestSignature('conv', a)).not.toBe(forestSignature('conv', otherStream));
    expect(forestSignature('conv-1', a)).not.toBe(forestSignature('conv-2', a));
  });
});
