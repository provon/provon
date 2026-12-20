import { describe, expect, it, vi } from 'vitest';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';
import {
  MemoryExtractionRecorderImpl,
  type MemoryExtractionSpanSink,
} from './memory-extraction-recorder';
import { hashMemoryExtractionSpanId } from './memory-extraction-span';
import type { MemoryExtractionExecutor } from './memory-extraction';
import type { MemoryConversationResult } from './memory-extraction';

function extractionResult(
  overrides: Partial<MemoryConversationResult> = {},
): MemoryConversationResult {
  return {
    conversationId: 'c1',
    focusPoints: 13,
    screeningModel: null,
    extractionModel: null,
    screened: true,
    relevant: true,
    matchedIndexes: [],
    candidates: 0,
    published: 0,
    created: 0,
    updated: 0,
    skipped: [],
    modelSpans: [],
    ...overrides,
  };
}

function evidenceWith(refs: unknown[]): ConversationEvidenceQueryService {
  return {
    conversationRefsForTraces: vi.fn(async () => refs),
  } as unknown as ConversationEvidenceQueryService;
}

describe('MemoryExtractionRecorderImpl span emission', () => {
  it('maps traces to conversations and records one span sink call per conversation', async () => {
    const evidence = evidenceWith([
      { traceId: 't1', conversationId: 'c1' },
      { traceId: 't2', conversationId: 'c1' },
      { traceId: 't3', conversationId: 'c2' },
    ]);
    const extract = vi
      .fn()
      .mockResolvedValueOnce(extractionResult({ conversationId: 'c1', published: 1 }))
      .mockResolvedValueOnce(extractionResult({ conversationId: 'c2', focusPoints: 5 }));
    const spanSink: MemoryExtractionSpanSink = { record: vi.fn(async () => undefined) };

    const recorder = new MemoryExtractionRecorderImpl(
      evidence,
      { extractConversation: extract } as unknown as MemoryExtractionExecutor,
      { spanSink },
    );

    await recorder.recordTraces('p1', ['t1', 't2', 't3']);

    expect(extract).toHaveBeenCalledTimes(2);
    // The lexicographically first trace is the deterministic primary trace,
    // and model spans are parented to the memory span id for that trace.
    const firstCallOptions = extract.mock.calls[0]![2] as {
      trace?: { traceId: string; parentSpanId: string };
    };
    expect(firstCallOptions.trace).toEqual({
      traceId: 't1',
      parentSpanId: hashMemoryExtractionSpanId('c1', 't1'),
    });
    expect(spanSink.record).toHaveBeenCalledTimes(2);
    const first = (spanSink.record as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(first.projectId).toBe('p1');
    expect(first.conversationId).toBe('c1');
    expect(first.traceIds).toEqual(['t1', 't2']);
    const second = (spanSink.record as ReturnType<typeof vi.fn>).mock.calls[1]![0];
    expect(second.conversationId).toBe('c2');
    expect(second.traceIds).toEqual(['t3']);
  });

  it('does not emit spans when the project has no active memory policy', async () => {
    const evidence = evidenceWith([{ traceId: 't1', conversationId: 'c1' }]);
    const extract = vi.fn(async () => extractionResult({ focusPoints: 0 }));
    const spanSink: MemoryExtractionSpanSink = { record: vi.fn(async () => undefined) };

    const recorder = new MemoryExtractionRecorderImpl(
      evidence,
      { extractConversation: extract } as unknown as MemoryExtractionExecutor,
      { spanSink },
    );

    await recorder.recordTraces('p1', ['t1']);
    expect(spanSink.record).not.toHaveBeenCalled();
  });

  it('contains a span sink failure so extraction recording still resolves', async () => {
    const evidence = evidenceWith([{ traceId: 't1', conversationId: 'c1' }]);
    const extract = vi.fn(async () => extractionResult());
    const logError = vi.fn();
    const spanSink: MemoryExtractionSpanSink = {
      record: vi.fn(async () => {
        throw new Error('span store down');
      }),
    };

    const recorder = new MemoryExtractionRecorderImpl(
      evidence,
      { extractConversation: extract } as unknown as MemoryExtractionExecutor,
      { spanSink, logError },
    );

    await expect(recorder.recordTraces('p1', ['t1'])).resolves.toBeUndefined();
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining('failed to record extraction span'),
      expect.any(Error),
    );
  });
});
