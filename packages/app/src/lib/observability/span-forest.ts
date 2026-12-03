/**
 * Pure span-forest helpers for the trace detail Tree pane.
 *
 * The Tree renders one forest built from a subject's ordered span summaries:
 * each trace is a root (its root span), parent links stay inside the same
 * trace, and every node has a tree-wide identity of `traceId:spanId`.
 *
 * Expansion state is derived from the *structural identity* of the forest, not
 * from the anchor trace id. The previous implementation keyed one-time
 * initialization off the anchor trace id, which stayed constant when the
 * single-trace overview was swapped for the whole-conversation forest after
 * mount, so the newly arrived turn roots were never expanded and the tree
 * appeared to collapse. These helpers make "which subject is this forest" and
 * "what should initially be expanded" explicit and unit-testable.
 */
import type { TraceSpanSummary } from '@provon/observability/trace/overview';

export interface SpanSummaryNode {
  summary: TraceSpanSummary;
  children: SpanSummaryNode[];
}

export interface SpanSummaryForest {
  roots: SpanSummaryNode[];
  byKey: Map<string, SpanSummaryNode>;
}

/** Tree-wide identity of a span: a span_id is only unique within its trace. */
export function spanSummaryKey(span: { traceId: string; spanId: string }): string {
  return `${span.traceId}:${span.spanId}`;
}

function compareSummaries(a: TraceSpanSummary, b: TraceSpanSummary): number {
  return a.startMs - b.startMs || a.spanId.localeCompare(b.spanId);
}

/**
 * Build the parent/child forest. A span whose parent is missing from its own
 * trace (a cross-trace parent link or an absent parent) roots that trace.
 */
export function buildSummaryForest(summaries: readonly TraceSpanSummary[]): SpanSummaryForest {
  const byKey = new Map<string, SpanSummaryNode>();
  for (const summary of summaries) {
    byKey.set(spanSummaryKey(summary), { summary, children: [] });
  }

  const roots: SpanSummaryNode[] = [];
  for (const summary of summaries) {
    const node = byKey.get(spanSummaryKey(summary));
    if (!node) continue;
    const parentKey = summary.parentSpanId ? `${summary.traceId}:${summary.parentSpanId}` : null;
    const parent = parentKey ? byKey.get(parentKey) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  roots.sort((a, b) => compareSummaries(a.summary, b.summary));
  for (const node of byKey.values()) {
    node.children.sort((a, b) => compareSummaries(a.summary, b.summary));
  }
  return { roots, byKey };
}

/**
 * Structural identity of the rendered forest. It changes exactly when the
 * subject stream (conversation id) or its set of trace roots changes, which is
 * when expansion state must be re-initialized. Same-subject growth (turn paging
 * in the Trajectory pane) does not touch the Tree and does not reset expansion.
 */
export function forestSignature(
  conversationId: string | null | undefined,
  summaries: readonly TraceSpanSummary[],
): string {
  const { roots } = buildSummaryForest(summaries);
  const rootKeys = roots.map((node) => spanSummaryKey(node.summary)).join('>');
  return `${conversationId ?? ''}::${summaries.length}::${rootKeys}`;
}
