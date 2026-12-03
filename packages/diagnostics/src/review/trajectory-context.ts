import type { ReviewSignalView } from './schema.js';
import type {
  CompressedTrajectoryContext,
  EvidenceFact,
  TrajectoryContextItem,
  TrajectoryMessageContext,
  TrajectorySegmentContext,
} from './schema.js';
import type { DiagnosticTrajectoryEvent, DiagnosticTrajectory } from '../trajectory/model.js';
import { isAgentInstructionNode } from '../trajectory/event-roles.js';

const DEFAULT_CONTENT_BUDGET = 8_000;
const DIRECT_MAX_CHARS = 1_200;
const ADJACENT_MAX_CHARS = 640;
const NEARBY_MAX_CHARS = 320;
const MIN_DETAIL_CHARS = 96;
const MAX_MATCH_EXCERPT_CHARS = 240;

export interface TrajectoryCompressionOptions {
  contentBudget?: number;
}

/**
 * Builds a multi-resolution trajectory around the evidence facts used by the
 * current review batch. Direct evidence stays detailed, structurally and
 * temporally adjacent messages receive progressively smaller previews, and
 * unrelated runs collapse into ordered segment summaries.
 *
 * The compressor never changes admissibility: only items carrying a factId may
 * be cited in a verdict. Segment summaries exist solely to preserve causal and
 * temporal context.
 */
export function compressTrajectoryForReview(
  conversation: DiagnosticTrajectory,
  signals: readonly ReviewSignalView[],
  facts: readonly EvidenceFact[],
  options: TrajectoryCompressionOptions = {},
): CompressedTrajectoryContext {
  const nodes = conversation.events;
  const nodeIndexByEventId = new Map(nodes.map((node, index) => [nodeEventId(node), index]));
  const factByNodeIndex = new Map<number, EvidenceFact>();
  for (const fact of facts) {
    const index = nodeIndexByEventId.get(fact.sourceEventId);
    if (index !== undefined) factByNodeIndex.set(index, fact);
  }
  const anchors = new Set(factByNodeIndex.keys());
  const graph = buildNodeGraph(nodes);
  const distance = shortestDistances(nodes.length, anchors, graph);
  const signalTerms = collectSignalTerms(signals);

  const forced = new Set<number>(anchors);
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!;
    if (
      (distance[index] ?? Number.POSITIVE_INFINITY) <= 1 ||
      isBoundaryNode(node, conversation, index)
    ) {
      forced.add(index);
    }
  }
  suppressRepeatedNarration(nodes, anchors, forced);

  const detailIndexes = [...forced].sort((a, b) => a - b);
  const allocations = allocateBudgets(
    detailIndexes,
    distance,
    anchors,
    options.contentBudget ?? DEFAULT_CONTENT_BUDGET,
  );

  const items: TrajectoryContextItem[] = [];
  let segmentIndexes: number[] = [];
  const flushSegment = () => {
    if (segmentIndexes.length === 0) return;
    items.push(summarizeSegment(nodes, segmentIndexes));
    segmentIndexes = [];
  };

  for (const index of indexesBySequence(nodes)) {
    if (!forced.has(index)) {
      segmentIndexes.push(index);
      continue;
    }
    flushSegment();
    const node = nodes[index]!;
    const fact = factByNodeIndex.get(index);
    const preview = compressMessageContent(
      node.content,
      allocations.get(index) ?? MIN_DETAIL_CHARS,
      signalTerms,
    );
    items.push({
      type: 'message',
      ...(fact ? { factId: fact.factId } : {}),
      sourceEventId: nodeEventId(node),
      sequence: node.sequence,
      kind: node.kind,
      title: node.title,
      status: node.status,
      toolName: node.toolName,
      evidenceDistance: distance[index] ?? Number.MAX_SAFE_INTEGER,
      content: preview.content,
      originalChars: preview.originalChars,
      omittedChars: preview.omittedChars,
      truncated: preview.truncated,
    });
  }
  flushSegment();

  const messages = items.filter(
    (item): item is TrajectoryMessageContext => item.type === 'message',
  );
  return {
    originalMessageCount: nodes.length,
    detailedMessageCount: messages.length,
    segmentCount: items.length - messages.length,
    contentChars: messages.reduce((sum, item) => sum + (item.content?.length ?? 0), 0),
    truncatedMessageCount: messages.filter((item) => item.truncated).length,
    items,
  };
}

function buildNodeGraph(nodes: readonly DiagnosticTrajectoryEvent[]): Map<number, Set<number>> {
  const graph = new Map<number, Set<number>>();
  const connect = (a: number, b: number) => {
    if (a === b) return;
    if (!graph.has(a)) graph.set(a, new Set());
    if (!graph.has(b)) graph.set(b, new Set());
    graph.get(a)!.add(b);
    graph.get(b)!.add(a);
  };
  const bySpan = new Map<string, number>();
  const orderedIndexes = indexesBySequence(nodes);
  nodes.forEach((node, index) => {
    const span = nodeSpanId(node);
    if (span) bySpan.set(span, index);
  });
  orderedIndexes.forEach((index, order) => {
    if (order > 0) connect(orderedIndexes[order - 1]!, index);
  });
  nodes.forEach((node, index) => {
    const parent = nodeParentSpanId(node);
    const parentIndex = parent ? bySpan.get(parent) : undefined;
    if (parentIndex !== undefined) connect(index, parentIndex);
  });
  return graph;
}

function shortestDistances(
  count: number,
  anchors: ReadonlySet<number>,
  graph: ReadonlyMap<number, ReadonlySet<number>>,
): number[] {
  const distance = Array.from({ length: count }, () => Number.POSITIVE_INFINITY);
  const queue: number[] = [];
  for (const anchor of anchors) {
    if (anchor < 0 || anchor >= count) continue;
    distance[anchor] = 0;
    queue.push(anchor);
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor]!;
    for (const next of graph.get(current) ?? []) {
      if (distance[next]! <= distance[current]! + 1) continue;
      distance[next] = distance[current]! + 1;
      queue.push(next);
    }
  }
  return distance;
}

function suppressRepeatedNarration(
  nodes: readonly DiagnosticTrajectoryEvent[],
  anchors: ReadonlySet<number>,
  forced: Set<number>,
): void {
  const handoffs = [...forced].filter((index) => isAgentInstructionNode(nodes[index]!));
  if (handoffs.length > 2) {
    const keep = new Set([handoffs[0]!, handoffs.at(-1)!]);
    for (const index of handoffs) if (!keep.has(index) && !anchors.has(index)) forced.delete(index);
  }
}

function allocateBudgets(
  indexes: readonly number[],
  distances: readonly number[],
  anchors: ReadonlySet<number>,
  totalBudget: number,
): Map<number, number> {
  const caps = new Map<number, number>();
  const weights = new Map<number, number>();
  for (const index of indexes) {
    const d = distances[index] ?? Number.POSITIVE_INFINITY;
    const cap = anchors.has(index)
      ? DIRECT_MAX_CHARS
      : d <= 1
        ? ADJACENT_MAX_CHARS
        : NEARBY_MAX_CHARS;
    caps.set(index, cap);
    weights.set(index, anchors.has(index) ? 8 : d <= 1 ? 4 : 2);
  }
  const result = new Map<number, number>();
  const effectiveMinimum = Math.min(
    MIN_DETAIL_CHARS,
    Math.max(24, Math.floor(totalBudget / Math.max(1, indexes.length))),
  );
  let remaining = Math.max(0, totalBudget - effectiveMinimum * indexes.length);
  for (const index of indexes) result.set(index, Math.min(effectiveMinimum, caps.get(index)!));

  let active = indexes.filter((index) => result.get(index)! < caps.get(index)!);
  while (remaining > 0 && active.length > 0) {
    const totalWeight = active.reduce((sum, index) => sum + weights.get(index)!, 0);
    let spent = 0;
    for (const index of active) {
      const share = Math.max(1, Math.floor((remaining * weights.get(index)!) / totalWeight));
      const room = caps.get(index)! - result.get(index)!;
      const grant = Math.min(room, share);
      result.set(index, result.get(index)! + grant);
      spent += grant;
    }
    if (spent === 0) break;
    remaining -= spent;
    active = active.filter((index) => result.get(index)! < caps.get(index)!);
  }
  return result;
}

function compressMessageContent(
  value: string | null,
  limit: number,
  signalTerms: readonly string[],
): {
  content: string | null;
  originalChars: number;
  omittedChars: number;
  truncated: boolean;
  matchExcerpt?: string;
} {
  if (value === null) return { content: null, originalChars: 0, omittedChars: 0, truncated: false };
  const chars = Array.from(value);
  if (chars.length <= limit) {
    return { content: value, originalChars: chars.length, omittedChars: 0, truncated: false };
  }

  const match = bestMatch(value, signalTerms);
  const marker = '\n…[omitted]…\n';
  const excerpt = match === null ? null : excerptAround(value, match, MAX_MATCH_EXCERPT_CHARS);
  const excerptCost = excerpt ? Array.from(excerpt).length + marker.length : 0;
  const remaining = Math.max(0, limit - marker.length - excerptCost);
  const head = Math.ceil(remaining / 2);
  const tail = Math.floor(remaining / 2);
  const parts = [Array.from(value).slice(0, head).join(''), marker];
  if (excerpt) parts.push(excerpt, marker);
  if (tail > 0) parts.push(Array.from(value).slice(-tail).join(''));
  const content = Array.from(parts.join('')).slice(0, limit).join('');
  return {
    content,
    originalChars: chars.length,
    omittedChars: Math.max(0, chars.length - Array.from(content.replaceAll(marker, '')).length),
    truncated: true,
    ...(excerpt ? { matchExcerpt: excerpt } : {}),
  };
}

function bestMatch(content: string, terms: readonly string[]): number | null {
  const lower = content.toLocaleLowerCase();
  let best: { index: number; length: number } | null = null;
  for (const term of terms) {
    const index = lower.indexOf(term);
    if (index < 0) continue;
    if (!best || term.length > best.length) best = { index, length: term.length };
  }
  return best?.index ?? null;
}

function excerptAround(content: string, index: number, limit: number): string {
  const chars = Array.from(content);
  const prefixLength = Array.from(content.slice(0, index)).length;
  const start = Math.max(0, prefixLength - Math.floor(limit / 2));
  return chars.slice(start, start + limit).join('');
}

function collectSignalTerms(signals: readonly ReviewSignalView[]): string[] {
  const terms = new Set<string>();
  for (const signal of signals) {
    // Neutral proposition text lives in the whitelisted facts bag.
    for (const value of Object.values(signal.facts)) {
      if (typeof value !== 'string') continue;
      for (const token of value.toLocaleLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []) {
        if (token === 'internal-runtime' || token === 'system') continue;
        terms.add(token);
      }
    }
  }
  return [...terms].sort((a, b) => b.length - a.length);
}

function summarizeSegment(
  nodes: readonly DiagnosticTrajectoryEvent[],
  indexes: readonly number[],
): TrajectorySegmentContext {
  const slice = indexes.map((index) => nodes[index]!);
  const kinds: Record<string, number> = {};
  const tools = new Set<string>();
  let errorCount = 0;
  let negativeResultCount = 0;
  for (const node of slice) {
    kinds[node.kind] = (kinds[node.kind] ?? 0) + 1;
    if (node.toolName) tools.add(node.toolName);
    if (node.kind === 'error' || node.status === 'error') errorCount += 1;
    if (node.isNegativeResult) negativeResultCount += 1;
  }
  const kindText = Object.entries(kinds)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, count]) => `${count} ${kind}`)
    .join(', ');
  const toolText = tools.size > 0 ? `; tools=${[...tools].sort().join(',')}` : '';
  const outcomeText =
    errorCount || negativeResultCount
      ? `; errors=${errorCount}; negativeResults=${negativeResultCount}`
      : '';
  return {
    type: 'segment',
    startSequence: slice[0]?.sequence ?? null,
    endSequence: slice.at(-1)?.sequence ?? null,
    messageCount: slice.length,
    kinds,
    tools: [...tools].sort(),
    errorCount,
    negativeResultCount,
    summary: `${slice.length} messages: ${kindText}${toolText}${outcomeText}`,
  };
}

function indexesBySequence(nodes: readonly DiagnosticTrajectoryEvent[]): number[] {
  return nodes
    .map((node, index) => ({ index, sequence: node.sequence ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.sequence - b.sequence || a.index - b.index)
    .map(({ index }) => index);
}

function isBoundaryNode(
  node: DiagnosticTrajectoryEvent,
  conversation: DiagnosticTrajectory,
  index: number,
): boolean {
  return (
    index === conversation.goalEventIndex ||
    index === conversation.finalAnswerEventIndex ||
    node.kind === 'error' ||
    node.status === 'error' ||
    node.isNegativeResult ||
    hasExplicitNegativeOutcome(node.content)
  );
}

function hasExplicitNegativeOutcome(content: string | null): boolean {
  if (!content) return false;
  return /(?:\b(?:error|http)\s*404\b|\bno such file\b|\benoent\b|\b(?:file|record|resource|entity)\s+(?:was\s+)?not\s+found\b)/i.test(
    content,
  );
}

function nodeEventId(node: DiagnosticTrajectoryEvent): string {
  return node.eventId;
}

function nodeSpanId(node: DiagnosticTrajectoryEvent): string | null {
  return node.spanId;
}

function nodeParentSpanId(node: DiagnosticTrajectoryEvent): string | null {
  return node.parentSpanId;
}
