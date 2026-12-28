import { describe, expect, it } from 'vitest';
import type { MemoryReconciliationResult } from './memory-reconciliation.js';
import {
  buildMemoryReconciliationSpan,
  hashMemoryReconciliationSpanId,
  MEMORY_RECONCILIATION_JOB_KIND,
  MEMORY_RECONCILIATION_SPAN_NAME,
} from './memory-reconciliation-span.js';

function result(overrides: Partial<MemoryReconciliationResult> = {}): MemoryReconciliationResult {
  return {
    projectId: 'p1',
    applied: true,
    status: 'completed',
    windowStartMs: 100,
    windowEndMs: 1_000,
    conversations: 2,
    memoriesConsidered: 4,
    memoriesTruncated: 0,
    focusPoints: 3,
    modelRef: 'cheap-model',
    operations: [],
    rejected: [],
    created: 1,
    updated: 0,
    archived: 1,
    skipped: [],
    ...overrides,
  };
}

describe('memory reconciliation span', () => {
  it('captures the run outcome on the analysis-run envelope', () => {
    const span = buildMemoryReconciliationSpan({
      projectId: 'p1',
      conversationId: 'c1',
      traceId: 'trace-1',
      spanId: 'span-1',
      parentSpanId: 'root-span',
      result: result(),
      startedAt: 100,
      finishedAt: 500,
    });

    expect(span.name).toBe(MEMORY_RECONCILIATION_SPAN_NAME);
    expect(span.trace_id).toBe('trace-1');
    expect(span.span_id).toBe('span-1');
    expect(span.parent_span_id).toBe('root-span');
    expect(span.status).toBe('OK');
    expect(span.attributes['provon.derived.kind']).toBe('conversation_analysis_run');
    expect(span.attributes['provon.analysis.job.kind']).toBe(MEMORY_RECONCILIATION_JOB_KIND);
    expect(span.attributes['provon.analysis.status']).toBe('completed');
    expect(span.attributes['provon.analysis.result_count']).toBe(2);
    expect(span.attributes['provon.analysis.window_start_ms']).toBe(100);
    expect(span.attributes['provon.analysis.window_end_ms']).toBe(1_000);
    expect(span.attributes['provon.memory.archived']).toBe(1);
    expect(span.attributes['provon.memory.model_ref']).toBe('cheap-model');
  });

  it('maps skipped and failed runs to the analysis status', () => {
    const skipped = buildMemoryReconciliationSpan({
      projectId: 'p1',
      conversationId: null,
      traceId: 'trace-1',
      spanId: 'span-1',
      parentSpanId: null,
      result: result({ status: 'skipped', skipped: ['no_new_evidence'], created: 0, archived: 0 }),
      startedAt: 1,
      finishedAt: 2,
    });
    expect(skipped.attributes['provon.analysis.status']).toBe('skipped');
    expect(skipped.attributes['provon.analysis.skip_reason']).toBe('no_new_evidence');
    expect(skipped.status).toBe('OK');

    const failed = buildMemoryReconciliationSpan({
      projectId: 'p1',
      conversationId: 'c1',
      traceId: 'trace-1',
      spanId: 'span-1',
      parentSpanId: null,
      result: result({
        status: 'failed',
        skipped: ['model_error:memory'],
        created: 0,
        archived: 0,
      }),
      startedAt: 1,
      finishedAt: 2,
    });
    expect(failed.status).toBe('ERROR');
    expect(failed.attributes['error.type']).toBe('memory_reconciliation_failed');
    expect(failed.attributes['provon.analysis.skip_reason']).toBe('model_error:memory');
  });

  it('hashes distinct deterministic 16-hex span ids per run and trace', () => {
    const first = hashMemoryReconciliationSpanId('p1', 'trace-1', 100);
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(hashMemoryReconciliationSpanId('p1', 'trace-1', 100)).toBe(first);
    expect(hashMemoryReconciliationSpanId('p1', 'trace-1', 101)).not.toBe(first);
    expect(hashMemoryReconciliationSpanId('p1', 'trace-2', 100)).not.toBe(first);
  });
});
