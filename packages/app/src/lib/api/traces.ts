import type { TraceIssueFilter } from '@provon/observability/trace-summary/issue-filter';
import type { ApiClient } from './client';
import { defaultTimeRange } from '@provon/observability/time-range';
import type {
  ConversationSummary as ConversationWireSummary,
  ObservedUserSummary as ObservedUserWireSummary,
  TraceLevelFilter,
  TraceSearchType,
  TraceSummary as TraceWireSummary,
  TraceStats,
} from '@provon/observability/trace-summary/read-model';
import type { TraceDetailSubject } from '@provon/observability/conversation/detail-subject';
import type { ConversationTraceSnapshot } from '@provon/observability/conversation/trace-snapshot';
import type { ConversationTraceSpanGroup } from '@provon/observability/conversation/span-forest';
import type { TraceOverview, TraceSpanSummary } from '@provon/observability/trace/overview';
import type { ConversationTrajectoryTurn } from '@provon/observability/conversation/trajectory-read-model';
import type {
  TrajectoryContentMap,
  TrajectoryStepContentRef,
} from '@provon/observability/conversation/trajectory-outline';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { ConversationListItem, TraceListItem, UserSummary } from './observability-read-model';

export interface ListTracesParams {
  limit?: number;
  cursor?: string | null;
  query?: string;
  searchType?: TraceSearchType[];
  /** Wire-level range: relative token (for example `6h` or `66d`) or custom `"<startMs>-<endMs>"`. */
  range?: string;
  level?: TraceLevelFilter[];
  issue?: TraceIssueFilter;
  /** JSON-encoded `FilterState` of structured column filters. */
  filter?: string;
}

export interface ListPagination {
  limit: number;
  nextCursor: string | null;
}

export interface ListTracesResponse {
  traces: TraceListItem[];
  pagination?: ListPagination;
}

export async function listTraces(
  client: ApiClient,
  params: ListTracesParams = {},
): Promise<ListTracesResponse> {
  const response = await client.get<{ traces: TraceWireSummary[]; pagination?: ListPagination }>(
    '/traces',
    {
      limit: params.limit,
      cursor: params.cursor || undefined,
      query: params.query,
      searchType: params.searchType?.join(','),
      range: params.range || defaultTimeRange,
      level: params.level?.join(','),
      issue: params.issue,
      filter: params.filter || undefined,
    },
  );
  return { ...response, traces: response.traces.map(traceSummaryFromWire) };
}

export function getTraceStats(
  client: ApiClient,
  params: Omit<ListTracesParams, 'limit' | 'cursor'> = {},
): Promise<TraceStats> {
  return client.get<TraceStats>('/traces/stats', {
    query: params.query,
    searchType: params.searchType?.join(','),
    range: params.range || defaultTimeRange,
    level: params.level?.join(','),
    issue: params.issue,
    filter: params.filter || undefined,
  });
}

export interface ListConversationsParams {
  limit?: number;
  cursor?: string | null;
  search?: string;
  searchType?: TraceSearchType[];
  issue?: TraceIssueFilter;
  userId?: string;
  range?: string;
  filter?: string;
}

export async function listConversations(
  client: ApiClient,
  params: ListConversationsParams = {},
): Promise<{ conversations: ConversationListItem[]; pagination?: ListPagination }> {
  const response = await client.get<{
    conversations: ConversationWireSummary[];
    pagination?: ListPagination;
  }>('/conversations', {
    limit: params.limit,
    cursor: params.cursor || undefined,
    search: params.search,
    searchType: params.searchType?.join(','),
    issue: params.issue,
    userId: params.userId,
    range: params.range || defaultTimeRange,
    filter: params.filter || undefined,
  });
  return {
    ...response,
    conversations: response.conversations.map(conversationSummaryFromWire),
  };
}

export async function listUsers(
  client: ApiClient,
  params: {
    limit?: number;
    cursor?: string | null;
    search?: string;
    range?: string;
    filter?: string;
  } = {},
): Promise<{ users: UserSummary[]; pagination?: ListPagination }> {
  const response = await client.get<{
    users: ObservedUserWireSummary[];
    pagination?: ListPagination;
  }>('/observed-users', {
    limit: params.limit,
    cursor: params.cursor || undefined,
    search: params.search,
    range: params.range || defaultTimeRange,
    filter: params.filter || undefined,
  });
  return { ...response, users: response.users.map(userSummaryFromWire) };
}

export async function getObservedUser(client: ApiClient, userId: string): Promise<UserSummary> {
  const response = await client.get<ObservedUserWireSummary>(
    `/observed-users/${encodeURIComponent(userId)}`,
  );
  return userSummaryFromWire(response);
}

export interface ListConversationTracesParams {
  cursor?: string | null;
  limit?: number;
  /** When provided, returns a page centered on this trace. Mutually exclusive with cursor. */
  anchorTraceId?: string;
}

export interface ConversationTracePagination {
  limit: number;
  nextCursor: string | null;
  prevCursor?: string | null;
  anchorIndex?: number | null;
  totalTraceCount?: number | null;
}

export function listConversationTraces(
  client: ApiClient,
  conversationId: string,
  params: ListConversationTracesParams = {},
): Promise<{ traces: ConversationTraceSnapshot[]; pagination?: ConversationTracePagination }> {
  return client.get<{
    traces: ConversationTraceSnapshot[];
    pagination?: ConversationTracePagination;
  }>(`/conversations/${encodeURIComponent(conversationId)}/traces`, {
    limit: params.limit,
    cursor: params.cursor || undefined,
    anchorTraceId: params.anchorTraceId || undefined,
  });
}

export interface ListConversationTrajectoryParams {
  cursor?: string | null;
  limit?: number;
  /** Initial trace storage anchor. Mutually exclusive with cursor. */
  anchorTraceId?: string;
  /** Selected span to resolve to its owning inference span. */
  anchorSpanId?: string;
  signal?: AbortSignal;
}

export interface ConversationTrajectoryPagination {
  limit: number;
  nextCursor: string | null;
  prevCursor: string | null;
}

export interface ConversationTrajectoryWindowWire {
  turns: ConversationTrajectoryTurn[];
  traceGroups: ConversationTraceSpanGroup[];
  spanSummaries: TraceSpanSummary[];
  totalSpanCount: number;
  spansTruncated: boolean;
  pagination: ConversationTrajectoryPagination;
}

export function listConversationTrajectory(
  client: ApiClient,
  conversationId: string,
  params: ListConversationTrajectoryParams = {},
): Promise<ConversationTrajectoryWindowWire> {
  return client.get<ConversationTrajectoryWindowWire>(
    `/conversations/${encodeURIComponent(conversationId)}/trajectory`,
    {
      limit: params.limit,
      cursor: params.cursor || undefined,
      anchorTraceId: params.anchorTraceId || undefined,
      anchorSpanId: params.anchorSpanId || undefined,
    },
    { signal: params.signal },
  );
}

export interface ListTraceSpansParams {
  cursor?: string | null;
  limit?: number;
  signal?: AbortSignal;
}
export interface ListTraceSpansResponse {
  spans: OTelSpan[];
  pagination: ListPagination;
}

export function listTraceSpansPage(
  client: ApiClient,
  traceId: string,
  params: ListTraceSpansParams = {},
): Promise<ListTraceSpansResponse> {
  return client.get<ListTraceSpansResponse>(
    `/traces/${encodeURIComponent(traceId)}/spans`,
    { limit: params.limit, cursor: params.cursor || undefined },
    { signal: params.signal },
  );
}

export async function listTraceSpans(client: ApiClient, traceId: string): Promise<OTelSpan[]> {
  const spans: OTelSpan[] = [];
  let cursor: string | null | undefined = null;
  do {
    const page = await listTraceSpansPage(client, traceId, { cursor, limit: 500 });
    spans.push(...page.spans);
    cursor = page.pagination.nextCursor;
  } while (cursor);
  return spans;
}

export function getTraceOverview(
  client: ApiClient,
  traceId: string,
  options: { limit: number; cursor?: string | null; signal?: AbortSignal },
): Promise<TraceOverview> {
  return client.get<TraceOverview>(
    `/traces/${encodeURIComponent(traceId)}`,
    { limit: options.limit, cursor: options.cursor ?? undefined },
    { signal: options.signal },
  );
}

export interface GetTraceDetailSubjectParams {
  anchorSpanId?: string | null;
  trajectoryLimit?: number;
  /** List/drawer row start time; bounds the anchor lookup to one day. */
  anchorStartedAt?: number | null;
  /** List/drawer conversation id; lets the window query resolve the anchor. */
  anchorConversationId?: string | null;
  signal?: AbortSignal;
}

/**
 * Wire form of the fused detail subject. The domain returns object trajectory
 * cursors; the API encodes them to opaque strings exactly like the paginated
 * trajectory endpoint, so the client type uses string cursors.
 */
export type TraceDetailSubjectWire = Omit<TraceDetailSubject, 'trajectoryPagination'> & {
  trajectoryPagination: {
    limit: number;
    prevCursor: string | null;
    nextCursor: string | null;
  };
};

/**
 * Loads an anchor-centered conversation window with the spans used by its turns.
 */
export function getTraceDetailSubject(
  client: ApiClient,
  traceId: string,
  params: GetTraceDetailSubjectParams = {},
): Promise<TraceDetailSubjectWire> {
  return client.get<TraceDetailSubjectWire>(
    `/traces/${encodeURIComponent(traceId)}/detail`,
    {
      anchorSpanId: params.anchorSpanId || undefined,
      trajectoryLimit: params.trajectoryLimit,
      anchorStartedAt: params.anchorStartedAt ?? undefined,
      anchorConversationId: params.anchorConversationId || undefined,
    },
    { signal: params.signal },
  );
}

export interface GetConversationDetailSubjectParams {
  anchorSpanId?: string | null;
  anchorTraceId?: string | null;
  trajectoryLimit?: number;
  signal?: AbortSignal;
}

/**
 * Loads an anchor-centered conversation window from the conversation identity
 * itself. The anchor is the span's owning trace when a span is given, otherwise
 * the trace hint, otherwise the conversation's newest trace.
 */
export function getConversationDetailSubject(
  client: ApiClient,
  conversationId: string,
  params: GetConversationDetailSubjectParams = {},
): Promise<TraceDetailSubjectWire> {
  return client.get<TraceDetailSubjectWire>(
    `/conversations/${encodeURIComponent(conversationId)}/detail`,
    {
      anchorSpanId: params.anchorSpanId || undefined,
      anchorTraceId: params.anchorTraceId || undefined,
      trajectoryLimit: params.trajectoryLimit,
    },
    { signal: params.signal },
  );
}

export function getSpan(
  client: ApiClient,
  traceId: string,
  spanId: string,
  options: { signal?: AbortSignal; startedAt?: number | null } = {},
): Promise<OTelSpan> {
  return client.get<OTelSpan>(
    `/traces/${encodeURIComponent(traceId)}/spans/${encodeURIComponent(spanId)}`,
    { startedAt: options.startedAt ?? undefined },
    { signal: options.signal },
  );
}

/**
 * Batch-resolve deferred full messages for the addressed trajectory steps.
 */
export function getTrajectoryContent(
  client: ApiClient,
  refs: TrajectoryStepContentRef[],
): Promise<TrajectoryContentMap> {
  return client
    .post<{ contents: TrajectoryContentMap }>('/trajectory/content', { refs })
    .then((response) => response.contents);
}

function traceSummaryFromWire(summary: TraceWireSummary): TraceListItem {
  return {
    key: summary.trace_id,
    traceId: summary.trace_id,
    rootSpanId: summary.root_span_id,
    rootSpanName: summary.root_span_name,
    startedAt: summary.started_at,
    durationMs: summary.duration_ms,
    status: summary.status.toLowerCase() === 'error' ? 'error' : 'ok',
    spanCount: summary.span_count,
    errorSpanCount: summary.error_span_count,
    totalCost: summary.total_cost_usd,
    totalTokens: summary.total_tokens,
    inputTokens: summary.input_tokens,
    outputTokens: summary.output_tokens,
    reasoningOutputTokens: summary.reasoning_output_tokens,
    cacheCreationInputTokens: summary.cache_creation_input_tokens,
    cacheReadInputTokens: summary.cache_read_input_tokens,
    guardrailRules: Object.keys(summary.guardrail_hits),
    environments: [...summary.environments],
    types: [...summary.types],
    models: [...summary.models],
    providers: [...summary.providers],
    agents: [...summary.agents],
    workflows: [...summary.workflows],
    userId: summary.user_id,
    userHash: summary.user_hash,
    conversationId: summary.conversation_id,
    inputPreview: summary.input_preview,
    outputPreview: summary.output_preview,
    firstIngestedAt: summary.first_ingested_at,
    lastIngestedAt: summary.last_ingested_at,
    updatedAt: summary.updated_at,
  };
}

function conversationSummaryFromWire(summary: ConversationWireSummary): ConversationListItem {
  return {
    key: `conversation:${summary.conversation_id}`,
    conversationId: summary.conversation_id,
    status: summary.status.toLowerCase() === 'error' ? 'error' : 'ok',
    startedAt: summary.started_at,
    finishedAt: summary.finished_at,
    durationMs: summary.duration_ms,
    totalCostUsd: summary.total_cost_usd,
    totalTokens: summary.total_tokens,
    inputTokens: summary.input_tokens,
    outputTokens: summary.output_tokens,
    reasoningOutputTokens: summary.reasoning_output_tokens,
    cacheCreationInputTokens: summary.cache_creation_input_tokens,
    cacheReadInputTokens: summary.cache_read_input_tokens,
    traceCount: summary.trace_count,
    spanCount: summary.span_count,
    errorSpanCount: summary.error_span_count,
    models: [...summary.models],
    userIds: [...summary.user_ids],
    inputPreview: summary.input_preview,
    outputPreview: summary.output_preview,
    firstIngestedAt: summary.first_ingested_at,
    lastIngestedAt: summary.last_ingested_at,
    updatedAt: summary.updated_at,
  };
}

function userSummaryFromWire(summary: ObservedUserWireSummary): UserSummary {
  return {
    id: summary.user_id,
    displayId: summary.user_id,
    identified: true,
    user: {
      id: summary.user_id,
      email: null,
      full_name: null,
      hash: summary.user_hash,
      name: null,
      roles: null,
    },
    traceIds: [],
    conversationIds: [],
    spanCount: summary.span_count,
    errorSpanCount: summary.error_span_count,
    firstSeen: summary.first_seen_at,
    lastSeen: summary.last_seen_at,
    totalCost: summary.total_cost_usd,
    totalTokens: summary.total_tokens,
    inputTokens: summary.input_tokens,
    outputTokens: summary.output_tokens,
    reasoningOutputTokens: summary.reasoning_output_tokens,
    cacheCreationInputTokens: summary.cache_creation_input_tokens,
    cacheReadInputTokens: summary.cache_read_input_tokens,
    attributeKeys: summary.user_hash ? ['user.id', 'user.hash'] : ['user.id'],
    status: summary.status.toLowerCase() === 'error' ? 'error' : 'ok',
    models: [...summary.models],
    environments: [...summary.environments],
    traceCount: summary.trace_count,
    conversationCount: summary.conversation_count,
    firstIngestedAt: summary.first_ingested_at,
    lastIngestedAt: summary.last_ingested_at,
    updatedAt: summary.updated_at,
  };
}
