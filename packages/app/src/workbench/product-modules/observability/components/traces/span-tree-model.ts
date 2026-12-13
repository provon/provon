/**
 * Pure view-model for the trace detail Span tree.
 *
 * Everything here is a deterministic function of the span summaries (plus the
 * provider catalog for model branding): converting lightweight summaries into
 * display spans, building the cross-trace forest, flattening it against the
 * expanded set and search query, computing the virtualization window, the
 * selected ancestor edges, the guide-line geometry and per-span visual
 * classification. No DOM, no Svelte — the SpanTree component only renders what
 * these helpers return, which keeps the tree behaviour unit-testable.
 *
 * Identity note: a span_id is only unique within its trace, and a
 * conversation-scoped tree holds several traces at once, so every node key is
 * `${traceId}:${spanId}` and parent links never cross trace boundaries.
 */
import type { JsonValue, OTelSpan } from '@provon/telemetry-schema';
import type { TraceSpanSummary } from '@provon/observability/trace/overview';
import type { GatewayProviderCatalog } from '$lib/gateway/provider-catalog';
import { getProviderOption, inferGatewayModelOption } from '$lib/gateway/provider-catalog';
import Activity from '@lucide/svelte/icons/activity';
import Bot from '@lucide/svelte/icons/bot';
import Wrench from '@lucide/svelte/icons/wrench';
import Database from '@lucide/svelte/icons/database';
import Boxes from '@lucide/svelte/icons/boxes';
import ListOrdered from '@lucide/svelte/icons/list-ordered';
import Sparkles from '@lucide/svelte/icons/sparkles';

export const TREE_ROW_HEIGHT = 36;
export const TREE_OVERSCAN = 8;
export const TREE_INDENT_REM = 1;
export const TREE_START_REM = 0.375;
export const TREE_DOT_RADIUS_REM = 0.5;

export interface FlatSpanNode {
  span: OTelSpan;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
  isLastChild: boolean;
  ancestorHasNextSibling: boolean[];
}

export interface SpanTreeNode {
  span: OTelSpan;
  children: SpanTreeNode[];
}

export interface SelectedTreeEdge {
  parentSpanId: string;
  childSpanId: string;
  parentColumnRem: number;
  childColumnRem: number;
  parentRowCenterPx: number;
  childRowCenterPx: number;
}

export interface SpanTreeIndex {
  spanById: Map<string, OTelSpan>;
  roots: SpanTreeNode[];
  /** Non-root branch keys; roots are structural anchors and always expanded. */
  collapsibleKeys: ReadonlySet<string>;
  rootSpan: OTelSpan | null;
  traceStartMs: number;
  traceTotalDuration: number;
  errorSpanCount: number;
  environment: string | null;
  modelId: string | null;
  provider: string | null;
  spanType: string | null;
  userId: string | null;
  conversationId: string | null;
}

export interface SpanModelDisplayInfo {
  modelId: string | null;
  modelLabel: string;
  provider: string | null;
  providerLabel: string | null;
  iconHref: string | null;
}

export interface SpanVisualInfo {
  icon: typeof Activity;
  iconHref: string | null;
  label: string;
  iconClass: string;
  boxClass: string;
  bgClass: string;
}

/** Tree-wide identity of a span: unique across the traces of a conversation. */
export function spanKey(span: Pick<OTelSpan, 'trace_id' | 'span_id'>): string {
  return `${span.trace_id}:${span.span_id}`;
}

/** Whether a keyboard event originates from a text-editing control. */
export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return Boolean(
    target.closest(
      'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="radio"], [role="slider"], [role="menu"], [role="listbox"]',
    ),
  );
}

/**
 * The Tree renders lightweight summaries, but the shared display helpers speak
 * OTel spans. Project a summary into a minimal display span (its attributes
 * carry the token/cost/model columns the tree shows).
 */
export function traceSpanNodeToDisplaySpan(node: TraceSpanSummary): OTelSpan {
  const attributes: Record<string, JsonValue> = {};
  if (node.environment) attributes.environment = node.environment;
  if (node.modelId) attributes.model = node.modelId;
  if (node.providerName) attributes['gen_ai.provider.name'] = node.providerName;
  if (node.spanType) attributes['span.type'] = node.spanType;
  if (node.inputTokens !== null) attributes['gen_ai.usage.input_tokens'] = node.inputTokens;
  if (node.outputTokens !== null) attributes['gen_ai.usage.output_tokens'] = node.outputTokens;
  if (node.reasoningOutputTokens !== null) {
    attributes['gen_ai.usage.reasoning.output_tokens'] = node.reasoningOutputTokens;
  }
  if (node.cacheCreationInputTokens !== null) {
    attributes['gen_ai.usage.cache_creation.input_tokens'] = node.cacheCreationInputTokens;
  }
  if (node.cacheReadInputTokens !== null) {
    attributes['gen_ai.usage.cache_read.input_tokens'] = node.cacheReadInputTokens;
  }
  if (node.inputCostUsd !== null) {
    attributes['gen_ai.cost.input.usd'] = node.inputCostUsd;
  }
  if (node.outputCostUsd !== null) {
    attributes['gen_ai.cost.output.usd'] = node.outputCostUsd;
  }
  if (node.reasoningOutputCostUsd !== null) {
    attributes['gen_ai.cost.reasoning_output.usd'] = node.reasoningOutputCostUsd;
  }
  if (node.cacheCreationInputCostUsd !== null) {
    attributes['gen_ai.cost.cache_creation.input.usd'] = node.cacheCreationInputCostUsd;
  }
  if (node.cacheReadInputCostUsd !== null) {
    attributes['gen_ai.cost.cache_read.input.usd'] = node.cacheReadInputCostUsd;
  }
  if (node.totalCostUsd !== null) attributes['gen_ai.cost.total_cost_usd'] = node.totalCostUsd;

  return {
    trace_id: node.traceId,
    span_id: node.spanId,
    parent_span_id: node.parentSpanId,
    name: node.name,
    kind: node.kind,
    start_ms: node.startMs,
    end_ms: node.endMs,
    status: node.status,
    resource_attributes: {},
    scope_name: null,
    attributes,
    events: [],
    user_id: node.userId,
    conversation_id: node.conversationId,
    user: null,
    gen_ai: null,
  };
}

export function buildSpanTreeIndex(inputSpans: readonly OTelSpan[]): SpanTreeIndex {
  const spanById = new Map<string, OTelSpan>();
  const nodeById = new Map<string, SpanTreeNode>();
  let traceStartMs = Number.POSITIVE_INFINITY;
  let traceEndMs = Number.NEGATIVE_INFINITY;
  let errorSpanCount = 0;
  let modelId: string | null = null;
  let provider: string | null = null;
  let spanType: string | null = null;
  let userId: string | null = null;
  let conversationId: string | null = null;
  let environment: string | null = null;

  for (const span of inputSpans) {
    spanById.set(spanKey(span), span);
    nodeById.set(spanKey(span), { span, children: [] });
    traceStartMs = Math.min(traceStartMs, span.start_ms);
    traceEndMs = Math.max(traceEndMs, span.end_ms);
    if (span.status === 'ERROR') errorSpanCount += 1;

    modelId ??= spanModelId(span);
    provider ??= spanProviderName(span);
    spanType ??= spanTypeOf(span);
    userId ??= firstPresent([
      span.user?.id,
      span.user?.email,
      span.user_id,
      spanAttributeValue(span, ['user.id', 'enduser.id', 'session.user_id']),
    ]);
    conversationId ??= firstPresent([span.conversation_id, span.gen_ai?.conversation_id]);
    environment ??= spanAttributeValue(span, [
      'deployment.environment.name',
      'deployment.environment',
      'environment',
      'service.environment',
    ]);
  }

  const roots: SpanTreeNode[] = [];
  for (const span of inputSpans) {
    const node = nodeById.get(spanKey(span))!;
    // Parent links stay inside their own trace: when the tree is scoped to a
    // conversation the spans span several traces, and a parent_span_id that
    // collides with a span of another trace must never nest one root in another.
    const parent = span.parent_span_id
      ? nodeById.get(`${span.trace_id}:${span.parent_span_id}`)
      : null;
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  roots.sort(compareSpanTreeNodes);
  const rootKeys = new Set(roots.map((node) => spanKey(node.span)));
  const collapsibleKeys = new Set<string>();
  for (const [key, node] of nodeById) {
    node.children.sort(compareSpanTreeNodes);
    if (node.children.length > 0 && !rootKeys.has(key)) collapsibleKeys.add(key);
  }

  return {
    spanById,
    roots,
    // Root children stay visible by definition; expansion state exists only for
    // nested branches that can meaningfully reveal or hide another level.
    collapsibleKeys,
    rootSpan: roots[0]?.span ?? inputSpans[0] ?? null,
    traceStartMs: inputSpans.length === 0 ? 0 : traceStartMs,
    traceTotalDuration: inputSpans.length === 0 ? 1 : Math.max(1, traceEndMs - traceStartMs),
    errorSpanCount,
    environment,
    modelId,
    provider,
    spanType,
    userId,
    conversationId,
  };
}

function compareSpanTreeNodes(a: SpanTreeNode, b: SpanTreeNode): number {
  return a.span.start_ms - b.span.start_ms || a.span.span_id.localeCompare(b.span.span_id);
}

export interface TerminalAnswerSpan {
  traceId: string;
  spanId: string;
}

/**
 * Resolve the span carrying a trace's terminal assistant reply.
 *
 * The tree pane only holds lightweight summaries, so this is a structural
 * heuristic rather than payload inspection: among the trace's model/inference
 * spans, the newest one that recorded output tokens is the final answer. The
 * caller loads that span's full payload on demand. It gives a root/workflow
 * span without its own Output a direct route to the real reply instead of a
 * dead-end empty state.
 */
export function findTerminalAnswerSpan(
  spans: readonly OTelSpan[],
  traceId: string | null | undefined,
): TerminalAnswerSpan | null {
  if (!traceId) return null;
  let winner: OTelSpan | null = null;
  let winnerHasOutput = false;
  for (const span of spans) {
    if (span.trace_id !== traceId || !isModelLikeSpan(span)) continue;
    const outputTokens = Number(span.attributes['gen_ai.usage.output_tokens']);
    const hasOutput = Number.isFinite(outputTokens) && outputTokens > 0;
    if (
      winner === null ||
      (hasOutput && !winnerHasOutput) ||
      (hasOutput === winnerHasOutput &&
        (span.end_ms > winner.end_ms ||
          (span.end_ms === winner.end_ms && span.span_id.localeCompare(winner.span_id) > 0)))
    ) {
      winner = span;
      winnerHasOutput = hasOutput;
    }
  }
  return winner ? { traceId: winner.trace_id, spanId: winner.span_id } : null;
}

/**
 * Ordinal of each trace in a merged conversation forest, ordered by its
 * earliest span. Used to label the otherwise identically named trace roots
 * (e.g. a primary run and its follow-up) without changing row geometry.
 */
export function traceOrderById(spans: readonly OTelSpan[]): Map<string, number> {
  const firstStart = new Map<string, number>();
  for (const span of spans) {
    const current = firstStart.get(span.trace_id);
    if (current === undefined || span.start_ms < current)
      firstStart.set(span.trace_id, span.start_ms);
  }
  return new Map(
    [...firstStart.entries()]
      .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
      .map(([traceId], index) => [traceId, index + 1]),
  );
}

/**
 * Flatten the forest into visible rows. Without a search query a row is visible
 * only when every ancestor is expanded; with a query every matching node is
 * shown (ancestry collapsed on purpose so matches surface regardless).
 */
export function flattenSpanTree(
  treeIndex: SpanTreeIndex,
  expandedKeys: ReadonlySet<string>,
  searchQuery: string,
): FlatSpanNode[] {
  if (treeIndex.roots.length === 0) return [];
  const flat: FlatSpanNode[] = [];
  const query = searchQuery.trim().toLowerCase();

  const processNode = (
    node: SpanTreeNode,
    depth: number,
    isVisible: boolean,
    isLastChild: boolean,
    ancestorHasNextSibling: boolean[],
  ) => {
    const hasChildren = node.children.length > 0;
    const isExpanded = depth === 0 || expandedKeys.has(spanKey(node.span));
    const matchesSearch = !query || node.span.name.toLowerCase().includes(query);

    if ((query || isVisible) && matchesSearch) {
      flat.push({
        span: node.span,
        depth,
        hasChildren,
        isExpanded,
        isLastChild,
        ancestorHasNextSibling,
      });
    }

    const childrenVisible = query ? true : isVisible && isExpanded;
    if (!childrenVisible) return;

    const childAncestors = [...ancestorHasNextSibling, !isLastChild];
    for (let i = 0; i < node.children.length; i++) {
      processNode(
        node.children[i],
        depth + 1,
        childrenVisible,
        i === node.children.length - 1,
        childAncestors,
      );
    }
  };

  for (let i = 0; i < treeIndex.roots.length; i++) {
    processNode(treeIndex.roots[i], 0, true, i === treeIndex.roots.length - 1, []);
  }

  return flat;
}

export interface VirtualTreeWindow {
  totalHeight: number;
  offsetY: number;
  rows: FlatSpanNode[];
}

/** Slice the flattened rows to the overscan window around the scroll position. */
export function computeVirtualWindow(
  flatTree: readonly FlatSpanNode[],
  scrollTop: number,
  viewportHeight: number,
): VirtualTreeWindow {
  const totalRows = flatTree.length;
  const height = viewportHeight || 600;
  const start = Math.max(0, Math.floor(scrollTop / TREE_ROW_HEIGHT) - TREE_OVERSCAN);
  const end = Math.min(
    totalRows,
    Math.ceil((scrollTop + height) / TREE_ROW_HEIGHT) + TREE_OVERSCAN,
  );
  return {
    totalHeight: totalRows * TREE_ROW_HEIGHT,
    offsetY: start * TREE_ROW_HEIGHT,
    rows: flatTree.slice(start, end),
  };
}

/** Highlight the ancestor path of the selected node (within its own trace). */
export function buildSelectedTreeEdges(
  flatTree: readonly FlatSpanNode[],
  selectedTreeKey: string | null,
): SelectedTreeEdge[] {
  if (!selectedTreeKey) return [];

  const visibleNodeById = new Map(
    flatTree.map((node, rowIndex) => [spanKey(node.span), { node, rowIndex }] as const),
  );
  const edges: SelectedTreeEdge[] = [];
  const visited = new Set<string>();
  let child = visibleNodeById.get(selectedTreeKey);

  while (child?.node.span.parent_span_id && !visited.has(spanKey(child.node.span))) {
    visited.add(spanKey(child.node.span));
    const parent = visibleNodeById.get(
      `${child.node.span.trace_id}:${child.node.span.parent_span_id}`,
    );
    if (!parent) break;

    edges.push({
      parentSpanId: spanKey(parent.node.span),
      childSpanId: spanKey(child.node.span),
      parentColumnRem: treeColumnCenterRem(parent.node.depth),
      childColumnRem: treeColumnCenterRem(child.node.depth),
      parentRowCenterPx: parent.rowIndex * TREE_ROW_HEIGHT + TREE_ROW_HEIGHT / 2,
      childRowCenterPx: child.rowIndex * TREE_ROW_HEIGHT + TREE_ROW_HEIGHT / 2,
    });
    child = parent;
  }

  return edges.reverse();
}

export function treeColumnCenterRem(level: number): number {
  return TREE_START_REM + level * TREE_INDENT_REM + TREE_DOT_RADIUS_REM;
}

export function treeGuideVerticals(node: FlatSpanNode): number[] {
  const lines: number[] = [];
  for (let level = 1; level < node.depth; level++) {
    if (node.ancestorHasNextSibling[level]) lines.push(treeColumnCenterRem(level - 1));
  }
  return lines;
}

export function firstPresent(
  values: Array<string | number | boolean | null | undefined>,
): string | null {
  for (const value of values) {
    if (value === null || value === undefined) continue;
    const text = String(value).trim();
    if (text.length > 0) return text;
  }
  return null;
}

function asText(value: JsonValue | unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

export function spanAttributeValue(span: OTelSpan, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = asText(span.attributes[key]);
    if (value) return value;
  }
  return null;
}

export function spanModelId(span: OTelSpan): string | null {
  return firstPresent([
    span.gen_ai?.response?.model,
    span.gen_ai?.request?.model,
    spanAttributeValue(span, [
      'gen_ai.response.model',
      'gen_ai.request.model',
      'llm.model_name',
      'model',
    ]),
  ]);
}

export function spanProviderName(span: OTelSpan): string | null {
  return firstPresent([
    span.gen_ai?.provider_name,
    spanAttributeValue(span, ['gen_ai.provider.name', 'llm.provider', 'ai.provider']),
  ]);
}

export function spanTypeOf(span: OTelSpan): string | null {
  return firstPresent([
    span.gen_ai?.span_type,
    spanAttributeValue(span, ['gen_ai.operation.name', 'span.type', 'type']),
  ]);
}

export function spanModelDisplayInfo(
  span: OTelSpan,
  providerCatalog: GatewayProviderCatalog,
): SpanModelDisplayInfo | null {
  const modelId = spanModelId(span);
  const provider = spanProviderName(span);
  if (!modelId && !provider) return null;

  const inferredFromModel = modelId ? inferGatewayModelOption(providerCatalog, modelId) : null;
  const inferredFromRoute =
    modelId && provider ? inferGatewayModelOption(providerCatalog, `${provider}/${modelId}`) : null;
  const providerOption = provider ? getProviderOption(providerCatalog, provider) : undefined;
  const option = inferredFromModel ?? inferredFromRoute;

  return {
    modelId,
    modelLabel: option?.modelLabel ?? modelId ?? providerOption?.label ?? provider ?? 'Model',
    provider,
    providerLabel: option?.providerLabel ?? providerOption?.label ?? provider,
    iconHref: option?.iconHref ?? providerOption?.iconHref ?? null,
  };
}

function isModelLikeSpan(span: OTelSpan): boolean {
  if (spanModelId(span)) return true;
  const name = span.name.toLowerCase();
  const type = spanTypeOf(span)?.toLowerCase() || '';
  return (
    name.includes('llm') ||
    name.includes('chat') ||
    name.includes('predict') ||
    name.includes('completion') ||
    type === 'llm' ||
    type === 'generation' ||
    type === 'inference'
  );
}

export function getSpanVisualInfo(
  span: OTelSpan,
  providerCatalog: GatewayProviderCatalog,
): SpanVisualInfo {
  const name = span.name.toLowerCase();
  const type = spanTypeOf(span)?.toLowerCase() || '';
  const modelInfo = spanModelDisplayInfo(span, providerCatalog);

  if (modelInfo && isModelLikeSpan(span)) {
    return {
      icon: Sparkles,
      iconHref: modelInfo.iconHref,
      label: [modelInfo.providerLabel, modelInfo.modelLabel].filter(Boolean).join(' · '),
      iconClass: 'text-muted-foreground',
      boxClass: 'border-border bg-background',
      bgClass: 'bg-muted-foreground',
    };
  }

  // Agent orchestration (invoke_agent, orchestrate, agent ...)
  if (name.includes('agent') || name.includes('orchestrate') || type === 'agent') {
    return visual(Bot, 'Agent');
  }
  // Retrieval (retrieval, retrieve, retriever)
  if (name.includes('retriev') || type === 'retriever') {
    return visual(Database, 'Retrieval');
  }
  // Embeddings
  if (name.includes('embed') || type === 'embedding') {
    return visual(Boxes, 'Embeddings');
  }
  // Rerank
  if (name.includes('rerank')) {
    return visual(ListOrdered, 'Rerank');
  }
  // LLM / chat / inference
  if (
    name.includes('llm') ||
    name.includes('chat') ||
    name.includes('predict') ||
    name.includes('completion') ||
    type === 'llm' ||
    type === 'generation' ||
    type === 'inference'
  ) {
    return visual(Sparkles, 'LLM');
  }
  // Tool execution (execute_tool, tool ...)
  if (name.includes('tool') || type === 'tool') {
    return visual(Wrench, 'Tool');
  }
  return visual(Activity, 'Span');
}

function visual(icon: typeof Activity, label: string): SpanVisualInfo {
  return {
    icon,
    iconHref: null,
    label,
    iconClass: 'text-muted-foreground',
    boxClass: 'border-border bg-background',
    bgClass: 'bg-muted-foreground',
  };
}
