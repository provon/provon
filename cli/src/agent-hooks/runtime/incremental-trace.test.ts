import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import {
  hashRootSpan,
  selectIncrementalTraceSpans,
  traceConversationId,
} from './incremental-trace.js';

function span(
  spanId: string,
  parentSpanId: string | null,
  attributes: Record<string, unknown> = {},
): OTelSpan {
  return {
    trace_id: 'trace-1',
    span_id: spanId,
    parent_span_id: parentSpanId,
    name: spanId,
    kind: 'INTERNAL',
    start_ms: 1,
    end_ms: 2,
    status: 'OK',
    attributes,
    resource_attributes: {},
    scope_name: 'test',
    events: [],
    conversation_id: 'conv-1',
  } as OTelSpan;
}

describe('selectIncrementalTraceSpans', () => {
  const root = span('root', null, { usage: 1 });
  const spans = [root, span('a', 'root'), span('b', 'root'), span('c', 'b')];

  it('sends the root plus every child on the first upload', () => {
    const selection = selectIncrementalTraceSpans(spans, new Set());
    expect(selection.spans.map((s) => s.span_id)).toEqual(['root', 'a', 'b', 'c']);
    expect(selection.freshSpanIds).toEqual(['a', 'b', 'c']);
    expect(selection.hasFreshChildren).toBe(true);
    expect(selection.rootIncluded).toBe(true);
    expect(selection.rootHash).toBe(hashRootSpan(root));
  });

  it('omits an unchanged acknowledged root on ordinary result events', () => {
    const rootHash = hashRootSpan(root);
    const selection = selectIncrementalTraceSpans(spans, new Set(['a', 'b', 'c']), {
      previousRootHash: rootHash,
    });
    expect(selection.spans).toEqual([]);
    expect(selection.freshSpanIds).toEqual([]);
    expect(selection.hasFreshChildren).toBe(false);
    expect(selection.rootIncluded).toBe(false);
  });

  it('sends a changed root even when all children are acknowledged', () => {
    const changedRoot = span('root', null, { usage: 2 });
    const selection = selectIncrementalTraceSpans(
      [changedRoot, ...spans.slice(1)],
      new Set(['a', 'b', 'c']),
      { previousRootHash: hashRootSpan(root) },
    );
    expect(selection.spans.map((s) => s.span_id)).toEqual(['root']);
    expect(selection.rootIncluded).toBe(true);
    expect(selection.rootHash).toBe(hashRootSpan(changedRoot));
  });

  it('forces the root for terminal and barrier events', () => {
    const selection = selectIncrementalTraceSpans(spans, new Set(['a', 'b', 'c']), {
      previousRootHash: hashRootSpan(root),
      forceRoot: true,
    });
    expect(selection.spans.map((s) => s.span_id)).toEqual(['root']);
    expect(selection.rootIncluded).toBe(true);
  });

  it('sends only newly seen children while preserving projection order', () => {
    const selection = selectIncrementalTraceSpans(spans, new Set(['a']), {
      previousRootHash: hashRootSpan(root),
    });
    expect(selection.spans.map((s) => s.span_id)).toEqual(['b', 'c']);
    expect(selection.freshSpanIds).toEqual(['b', 'c']);
  });

  it('does not treat a parent-null standalone span as an ackable child', () => {
    const standalone = span('orphan', null);
    const selection = selectIncrementalTraceSpans([standalone], new Set());
    expect(selection.spans.map((s) => s.span_id)).toEqual(['orphan']);
    expect(selection.freshSpanIds).toEqual([]);
  });

  it('returns the root conversation id', () => {
    expect(traceConversationId(spans)).toBe('conv-1');
    expect(traceConversationId([span('child', 'root')])).toBeNull();
  });
});
