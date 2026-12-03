import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The Tree view of the fused trace/conversation detail view must show the
 * span forest of the whole conversation — one root per turn — not just the
 * anchor trace's spans.
 *
 * After the visual split, responsibilities live in three places:
 *   - span-tree-model.ts holds the pure keying/parent/flatten logic;
 *   - SpanTree.svelte renders rows and reports a clicked row's trace;
 *   - TraceDetailView.svelte is the composition view (selection key +
 *     forest-identity expansion initialization).
 *
 * Two properties make the forest correct, and both are easy to regress:
 *   1. tree identity is `traceId:spanId`, because span ids only disambiguate
 *      within one trace;
 *   2. parent links are resolved inside the span's own trace, so a turn is
 *      never nested inside another turn by an id collision.
 */
const DETAIL_VIEW = resolve(__dirname, 'TraceDetailView.svelte');
const SPAN_TREE = resolve(__dirname, 'SpanTree.svelte');
const TREE_MODEL = resolve(__dirname, 'span-tree-model.ts');
const DETAIL_PAGE = resolve(__dirname, '../TraceDetailPage.svelte');
const DRAWER = resolve(__dirname, 'TraceDetailDrawer.svelte');

function source(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('conversation-scoped span tree', () => {
  it('keys tree nodes by trace and span, not by span id alone', () => {
    const src = source(TREE_MODEL);

    expect(src).toContain('function spanKey(');
    expect(src).toContain('return `${span.trace_id}:${span.span_id}`;');
    expect(src).toContain('nodeById.set(spanKey(span)');
    expect(src).toContain('spanById.set(spanKey(span)');
  });

  it('resolves parents within the span own trace so turns never nest', () => {
    const src = source(TREE_MODEL);

    expect(src).toContain('nodeById.get(`${span.trace_id}:${span.parent_span_id}`)');
    // The old trace-agnostic lookup would nest one turn under another.
    expect(src).not.toContain('nodeById.get(span.parent_span_id)');
  });

  it('tracks the selection by tree key in the view and reports the trace of a clicked row', () => {
    const view = source(DETAIL_VIEW);
    const tree = source(SPAN_TREE);

    expect(view).toContain('const selectedTreeKey = $derived(');
    expect(view).toContain('selectedSpanTraceId ?? effectiveTraceId');
    expect(tree).toContain('onSelectSpan?.(node.span.span_id, node.span.trace_id)');
    expect(tree).toContain('onSelectSpan(nextSpan.span_id, nextSpan.trace_id)');
    // Row identity must not fall back to bare span ids anywhere in the tree.
    expect(tree).not.toContain('selectedSpanId === node.span.span_id');
  });

  it('renders nested expand controls while treating forest roots as always expanded', () => {
    const tree = source(SPAN_TREE);
    const view = source(DETAIL_VIEW);

    expect(tree).toContain('id={`span-tree-row-${treeKey}`}');
    expect(tree).toContain('{#if node.hasChildren && !isRoot}');
    expect(tree).toContain('onToggleExpand?.(treeKey, event)');
    expect(view).toContain('if (!treeIndex.collapsibleKeys.has(treeKey)) return;');
    expect(view).toContain(': new Set();');
  });

  it.each([
    ['page', DETAIL_PAGE],
    ['drawer', DRAWER],
  ])(
    'feeds the %s Tree from the single unified session (no post-mount source swap)',
    (_presentation, path) => {
      const src = source(path);

      expect(src).toContain('createTraceDetailSession');
      expect(src).toContain('spanSummaries={session.spanSummaries}');
      // The old two-source design (single-trace overview swapped for a
      // conversation forest after mount) must not return.
      expect(src).not.toContain('createConversationSpanSession');
      expect(src).not.toContain('usesConversationTree');
    },
  );

  it('initializes every new forest expanded from structural branch keys', () => {
    const src = source(DETAIL_VIEW);
    expect(src).toContain('forestSignature(conversationId, spanSummaries)');
    expect(src).toContain('expandedSpanIds = new Set(treeIndex.collapsibleKeys)');
    expect(src).not.toContain('initialExpandedKeys');
    expect(src).not.toContain('AUTO_EXPAND_LIMIT');
  });
});
