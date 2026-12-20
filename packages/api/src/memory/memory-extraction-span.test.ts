import { describe, expect, it, vi } from 'vitest';
import type { TraceStore } from '@provon/observability/trace/store';
import type { MemoryConversationResult } from './memory-extraction.js';
import {
  buildMemoryExtractionSpan,
  hashMemoryExtractionSpanId,
  memoryExtractionRunStatus,
  TraceStoreMemoryExtractionSpanSink,
} from './memory-extraction-span.js';

function result(overrides: Partial<MemoryConversationResult> = {}): MemoryConversationResult {
  return {
    conversationId: 'conv_1',
    focusPoints: 13,
    screeningModel: 'cheap-model',
    extractionModel: null,
    screened: true,
    relevant: true,
    candidates: 4,
    published: 2,
    created: 1,
    updated: 1,
    skipped: [],
    modelSpans: [],
    ...overrides,
  };
}

describe('memory extraction span', () => {
  it('captures the screening structure as provon.memory attributes', () => {
    const span = buildMemoryExtractionSpan({
      conversationId: 'conv_1',
      traceId: 'trace-1',
      parentSpanId: 'root-span',
      result: result(),
      startedAt: 1000,
      finishedAt: 1500,
    });

    expect(span.name).toBe('provon.memory.extraction');
    expect(span.trace_id).toBe('trace-1');
    expect(span.parent_span_id).toBe('root-span');
    expect(span.kind).toBe('INTERNAL');
    expect(span.status).toBe('OK');
    expect(span.start_ms).toBe(1000);
    expect(span.end_ms).toBe(1500);
    expect(span.attributes['provon.derived.kind']).toBe('conversation_analysis_run');
    expect(span.attributes['provon.analysis.job.kind']).toBe('memory_extraction');
    expect(span.attributes['provon.analysis.status']).toBe('completed');
    expect(span.attributes['provon.memory.focus_points']).toBe(13);
    expect(span.attributes['provon.memory.screening_model']).toBe('cheap-model');
    // Null model refs (project default) are omitted by the compact attribute convention.
    expect(span.attributes['provon.memory.extraction_model']).toBeUndefined();
    expect(span.attributes['provon.memory.relevant']).toBe(true);
    expect(span.attributes['provon.memory.published']).toBe(2);
  });

  it('records an irrelevant screening outcome as completed with filtered_irrelevant reason', () => {
    const span = buildMemoryExtractionSpan({
      conversationId: 'conv_2',
      traceId: 'trace-2',
      parentSpanId: null,
      result: result({
        relevant: false,
        published: 0,
        skipped: ['filtered_irrelevant'],
      }),
      startedAt: 1,
      finishedAt: 2,
    });

    expect(memoryExtractionRunStatus(result({ skipped: ['filtered_irrelevant'] }))).toBe(
      'completed',
    );
    expect(span.attributes['provon.analysis.status']).toBe('completed');
    expect(span.attributes['provon.analysis.skip_reason']).toBe('filtered_irrelevant');
    expect(span.attributes['provon.memory.relevant']).toBe(false);
    expect(span.attributes['provon.memory.extraction_attempted']).toBe(false);
  });

  it('maps a missing model/evidence precondition to skipped', () => {
    const skipped = result({ screened: false, relevant: true, skipped: ['model_not_configured'] });
    expect(memoryExtractionRunStatus(skipped)).toBe('skipped');
    const span = buildMemoryExtractionSpan({
      conversationId: 'c',
      traceId: 't',
      parentSpanId: null,
      result: skipped,
      startedAt: 1,
      finishedAt: 2,
    });
    expect(span.status).toBe('OK');
    expect(span.attributes['provon.analysis.status']).toBe('skipped');
    expect(span.attributes['provon.analysis.skip_reason']).toBe('model_not_configured');
  });

  it('maps an extraction model failure to ERROR status', () => {
    const failed = result({ skipped: ['model_error:memory'] });
    expect(memoryExtractionRunStatus(failed)).toBe('failed');
    const span = buildMemoryExtractionSpan({
      conversationId: 'c',
      traceId: 't',
      parentSpanId: null,
      result: failed,
      startedAt: 1,
      finishedAt: 2,
    });
    expect(span.status).toBe('ERROR');
    expect(span.attributes['provon.analysis.status']).toBe('failed');
    expect(span.attributes['error.type']).toBe('memory_extraction_failed');
  });

  it('mints a deterministic 16-hex span id per conversation and trace', () => {
    const a = hashMemoryExtractionSpanId('conv', 'trace');
    const b = hashMemoryExtractionSpanId('conv', 'trace');
    const otherTrace = hashMemoryExtractionSpanId('conv', 'other');
    const otherConv = hashMemoryExtractionSpanId('other', 'trace');
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).not.toBe(otherTrace);
    expect(a).not.toBe(otherConv);
  });
});

describe('TraceStoreMemoryExtractionSpanSink', () => {
  it('appends one prepared span per source trace and resolves root parents', async () => {
    const appendSpans = vi.fn(async () => undefined);
    const traceStore = {
      getTraceRootSpanIds: vi.fn(async () => new Map([['t1', 'root-1']])),
      appendSpans,
    } as unknown as TraceStore;
    const sink = new TraceStoreMemoryExtractionSpanSink(traceStore);

    await sink.record({
      projectId: 'p1',
      conversationId: 'c1',
      traceIds: ['t1', 't2'],
      result: result(),
      startedAt: 1,
      finishedAt: 2,
    });

    expect(traceStore.getTraceRootSpanIds).toHaveBeenCalledWith('p1', ['t1', 't2']);
    expect(appendSpans).toHaveBeenCalledOnce();
    const [projectId, writes] = appendSpans.mock.calls[0] as [string, unknown[]];
    expect(projectId).toBe('p1');
    expect(writes).toHaveLength(2);
    const first = writes[0] as { sourceSpan: { trace_id: string; parent_span_id: string | null } };
    expect(first.sourceSpan.trace_id).toBe('t1');
    expect(first.sourceSpan.parent_span_id).toBe('root-1');
    const second = writes[1] as { sourceSpan: { trace_id: string; parent_span_id: string | null } };
    expect(second.sourceSpan.trace_id).toBe('t2');
    expect(second.sourceSpan.parent_span_id).toBeNull();
  });

  it('fails soft with null parents when root lookup throws', async () => {
    const appendSpans = vi.fn(async () => undefined);
    const traceStore = {
      getTraceRootSpanIds: vi.fn(async () => {
        throw new Error('boom');
      }),
      appendSpans,
    } as unknown as TraceStore;
    const sink = new TraceStoreMemoryExtractionSpanSink(traceStore);

    await sink.record({
      projectId: 'p1',
      conversationId: 'c1',
      traceIds: ['t1'],
      result: result(),
      startedAt: 1,
      finishedAt: 2,
    });

    expect(appendSpans).toHaveBeenCalledOnce();
  });

  it('appends gateway model spans together with the memory spans', async () => {
    const appendSpans = vi.fn(async () => undefined);
    const traceStore = {
      getTraceRootSpanIds: vi.fn(async () => new Map()),
      appendSpans,
    } as unknown as TraceStore;
    const sink = new TraceStoreMemoryExtractionSpanSink(traceStore);
    const modelSpan = buildMemoryExtractionSpan({
      conversationId: 'c1',
      traceId: 't1',
      parentSpanId: hashMemoryExtractionSpanId('c1', 't1'),
      result: result(),
      startedAt: 1,
      finishedAt: 2,
    });

    await sink.record({
      projectId: 'p1',
      conversationId: 'c1',
      traceIds: ['t1'],
      result: result(),
      startedAt: 1,
      finishedAt: 2,
      modelSpans: [modelSpan],
    });

    const [, writes] = appendSpans.mock.calls[0] as [string, unknown[]];
    expect(writes).toHaveLength(2);
  });
});
