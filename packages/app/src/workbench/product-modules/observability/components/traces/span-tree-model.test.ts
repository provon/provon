import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import { EMPTY_GATEWAY_PROVIDER_CATALOG } from '$lib/gateway/provider-catalog';
import {
  buildSpanTreeIndex,
  buildSelectedTreeEdges,
  computeVirtualWindow,
  findTerminalAnswerSpan,
  flattenSpanTree,
  getSpanVisualInfo,
  spanKey,
  traceOrderById,
  TREE_ROW_HEIGHT,
  traceSpanNodeToDisplaySpan,
} from './span-tree-model';
import type { TraceSpanSummary } from '@provon/observability/trace/overview';

function summary(
  overrides: Partial<TraceSpanSummary> & { traceId: string; spanId: string },
): TraceSpanSummary {
  return {
    parentSpanId: null,
    name: overrides.spanId,
    kind: 'INTERNAL',
    startMs: 0,
    endMs: 1,
    status: 'UNSET',
    environment: null,
    modelId: null,
    providerName: null,
    spanType: null,
    inputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    cacheCreationInputTokens: null,
    cacheReadInputTokens: null,
    inputCostUsd: null,
    outputCostUsd: null,
    reasoningOutputCostUsd: null,
    cacheCreationInputCostUsd: null,
    cacheReadInputCostUsd: null,
    totalCostUsd: null,
    userId: null,
    conversationId: null,
    ...overrides,
  } as TraceSpanSummary;
}

function displaySpans(summaries: TraceSpanSummary[]): OTelSpan[] {
  return summaries.map(traceSpanNodeToDisplaySpan);
}

describe('span tree model', () => {
  it('keys nodes by trace:span and never nests one trace root under another', () => {
    // Two traces whose span ids collide on parent/root names.
    const spans = displaySpans([
      summary({ traceId: 't-a', spanId: 'root', startMs: 0 }),
      summary({ traceId: 't-a', spanId: 'child', parentSpanId: 'root', startMs: 1 }),
      // t-b.child names t-a's root as parent, but the link must NOT cross traces.
      summary({ traceId: 't-b', spanId: 'child', parentSpanId: 'root', startMs: 2 }),
    ]);

    const index = buildSpanTreeIndex(spans);

    expect(index.roots.map((node) => spanKey(node.span)).sort()).toEqual(['t-a:root', 't-b:child']);
    const aRoot = index.roots.find((node) => node.span.trace_id === 't-a');
    expect(aRoot?.children.map((node) => spanKey(node.span))).toEqual(['t-a:child']);
    // t-b:child roots its own trace instead of nesting under t-a:root.
    const bRoot = index.roots.find((node) => node.span.trace_id === 't-b');
    expect(bRoot?.children).toEqual([]);
  });

  it('keeps roots expanded while nested branches remain collapsible', () => {
    const spans = displaySpans([
      summary({ traceId: 't', spanId: 'root', startMs: 0 }),
      summary({ traceId: 't', spanId: 'branch', parentSpanId: 'root', name: 'alpha', startMs: 1 }),
      summary({ traceId: 't', spanId: 'leaf', parentSpanId: 'branch', name: 'beta', startMs: 2 }),
    ]);
    const index = buildSpanTreeIndex(spans);

    expect(index.collapsibleKeys).toEqual(new Set(['t:branch']));
    // Empty expansion state still shows the structural root and its first level.
    expect(flattenSpanTree(index, new Set<string>(), '').map((n) => n.span.span_id)).toEqual([
      'root',
      'branch',
    ]);
    expect(flattenSpanTree(index, index.collapsibleKeys, '').map((n) => n.span.span_id)).toEqual([
      'root',
      'branch',
      'leaf',
    ]);
    // Search surfaces a deep match even when its nested ancestor is collapsed.
    expect(flattenSpanTree(index, new Set<string>(), 'beta').map((n) => n.span.span_id)).toEqual([
      'leaf',
    ]);
  });

  it('expands a large tree while keeping the rendered window bounded', () => {
    const spans = displaySpans([
      summary({ traceId: 'large', spanId: 'root', startMs: 0 }),
      ...Array.from({ length: 610 }, (_, index) =>
        summary({
          traceId: 'large',
          spanId: `child-${index}`,
          parentSpanId: 'root',
          startMs: index + 1,
        }),
      ),
    ]);
    const index = buildSpanTreeIndex(spans);

    expect(index.collapsibleKeys).toEqual(new Set());
    const expanded = flattenSpanTree(index, index.collapsibleKeys, '');
    expect(expanded).toHaveLength(611);

    const visible = computeVirtualWindow(expanded, 0, 600);
    expect(visible.totalHeight).toBe(611 * TREE_ROW_HEIGHT);
    expect(visible.rows.length).toBeLessThan(611);
    expect(visible.rows.length).toBeLessThanOrEqual(Math.ceil(600 / TREE_ROW_HEIGHT) + 8);
  });

  it('virtual window slices rows around the scroll position with overscan', () => {
    const flat = Array.from({ length: 100 }, (_, i) => ({
      span: { trace_id: 't', span_id: `s${i}` } as OTelSpan,
      depth: 0,
      hasChildren: false,
      isExpanded: false,
      isLastChild: true,
      ancestorHasNextSibling: [],
    }));
    const window0 = computeVirtualWindow(flat, 0, 2 * TREE_ROW_HEIGHT);
    // starts at 0 (clamped), ends at ceil(2)+overscan.
    expect(window0.offsetY).toBe(0);
    expect(window0.totalHeight).toBe(100 * TREE_ROW_HEIGHT);
    expect(window0.rows.length).toBeLessThan(flat.length);
    expect(window0.rows[0]?.span.span_id).toBe('s0');

    const scrolled = computeVirtualWindow(flat, 50 * TREE_ROW_HEIGHT, 2 * TREE_ROW_HEIGHT);
    expect(scrolled.offsetY).toBe((50 - 8) * TREE_ROW_HEIGHT);
  });

  it('builds ancestor edges inside one trace using visible row positions', () => {
    const spans = displaySpans([
      summary({ traceId: 't', spanId: 'root', startMs: 0 }),
      summary({ traceId: 't', spanId: 'child', parentSpanId: 'root', startMs: 1 }),
      summary({ traceId: 't', spanId: 'leaf', parentSpanId: 'child', startMs: 2 }),
    ]);
    const index = buildSpanTreeIndex(spans);
    const flat = flattenSpanTree(index, new Set(['t:root', 't:child']), '');
    const edges = buildSelectedTreeEdges(flat, 't:leaf');

    expect(edges.map((edge) => [edge.parentSpanId, edge.childSpanId])).toEqual([
      ['t:root', 't:child'],
      ['t:child', 't:leaf'],
    ]);
  });

  it('classifies a model span without throwing on an empty catalog', () => {
    const span = traceSpanNodeToDisplaySpan(
      summary({ traceId: 't', spanId: 'llm', spanType: 'llm', name: 'chat call' }),
    );
    expect(getSpanVisualInfo(span, EMPTY_GATEWAY_PROVIDER_CATALOG).label).toBe('LLM');
  });

  it('finds the newest output-bearing chat span as the terminal answer', () => {
    const spans = displaySpans([
      summary({ traceId: 't', spanId: 'root', name: 'invoke_workflow w', startMs: 0, endMs: 100 }),
      summary({
        traceId: 't',
        spanId: 'chat-plan',
        name: 'chat model',
        spanType: 'chat',
        startMs: 10,
        endMs: 90,
        outputTokens: 120,
      }),
      summary({
        traceId: 't',
        spanId: 'chat-final',
        name: 'chat model',
        spanType: 'chat',
        startMs: 91,
        endMs: 99,
        outputTokens: 800,
      }),
    ]);

    expect(findTerminalAnswerSpan(spans, 't')).toEqual({ traceId: 't', spanId: 'chat-final' });
  });

  it('ignores model spans of other traces when resolving a conversation forest', () => {
    const spans = displaySpans([
      summary({
        traceId: 't-a',
        spanId: 'chat-a',
        name: 'chat model',
        spanType: 'chat',
        endMs: 50,
        outputTokens: 10,
      }),
      summary({
        traceId: 't-b',
        spanId: 'chat-b',
        name: 'chat model',
        spanType: 'chat',
        endMs: 90,
        outputTokens: 20,
      }),
    ]);

    expect(findTerminalAnswerSpan(spans, 't-a')).toEqual({ traceId: 't-a', spanId: 'chat-a' });
  });

  it('returns null when the trace has no model span', () => {
    const spans = displaySpans([
      summary({ traceId: 't', spanId: 'tool', name: 'execute_tool CRM', endMs: 12 }),
    ]);
    expect(findTerminalAnswerSpan(spans, 't')).toBeNull();
    expect(findTerminalAnswerSpan(spans, null)).toBeNull();
  });

  it('orders merged conversation traces by earliest span', () => {
    const spans = displaySpans([
      summary({ traceId: 'followup', spanId: 'f-root', startMs: 90_000 }),
      summary({ traceId: 'primary', spanId: 'p-root', startMs: 1_000 }),
      summary({ traceId: 'primary', spanId: 'p-child', startMs: 2_000 }),
    ]);
    expect([...traceOrderById(spans).entries()]).toEqual([
      ['primary', 1],
      ['followup', 2],
    ]);
  });
});
