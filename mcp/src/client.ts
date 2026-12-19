import type { ProvonMcpConfig } from './config.js';
import type { FilterCondition } from './filters.js';

/** The stored trace summary shape returned by `GET /v1/projects/:projectId/traces`. */
export interface TraceSummaryRow {
  trace_id: string;
  root_span_name: string;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  span_count: number;
  error_span_count: number;
  status: string;
  conversation_id: string | null;
  user_id: string | null;
  models: string[];
  providers: string[];
  total_tokens: number;
  total_cost_usd: number;
  input_preview: string | null;
  output_preview: string | null;
  guardrail_hits?: Record<string, number> | null;
}

/** The conversation rollup returned by `GET /v1/projects/:projectId/conversations`. */
export interface ConversationSummaryRow {
  conversation_id: string;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  trace_count: number;
  span_count: number;
  error_span_count: number;
  status: string;
  primary_user_id: string | null;
  user_ids: string[];
  models: string[];
  total_tokens: number;
  total_cost_usd: number;
  input_preview: string | null;
  output_preview: string | null;
}

/** The transferable profile returned by `GET /v1/projects/:projectId/gateway/guardrails`. */
export interface GuardrailProfileRow {
  schema: string;
  mode: string;
  parallelChecks?: boolean;
  rules: Array<{
    rule: string;
    enabled: boolean;
    action: string;
    params?: Record<string, unknown>;
  }>;
}

export interface TraceSpanRow {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  startMs: number;
  endMs: number;
  status: string;
  totalCostUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  modelId: string | null;
  providerName: string | null;
}

export interface TraceOverviewSummaryRow {
  traceId: string;
  rootSpanId: string | null;
  rootSpanName: string | null;
  startMs: number;
  endMs: number;
  durationMs: number;
  spanCount: number;
  errorSpanCount: number;
  totalCostUsd: number | null;
  environment: string | null;
  modelId: string | null;
  providerName: string | null;
  spanType: string | null;
  userId: string | null;
  conversationId: string | null;
}

export interface TraceOverviewRow {
  summary: TraceOverviewSummaryRow | null;
  spanSummaries: TraceSpanRow[];
  hasMoreSpans?: boolean;
  nextSpanCursor?: string | null;
  totalSpanCount?: number;
}

/** The span forest returned by `GET /v1/projects/:projectId/conversations/:conversationId/spans`. */
export interface ConversationSpanForestRow {
  conversationId: string;
  traceGroups: Array<{
    traceId: string;
    rootSpanId: string | null;
    rootSpanName: string;
    startedAt: number;
    turnNumber: number;
  }>;
  spanSummaries: TraceSpanRow[];
  totalSpanCount: number;
  expectedSpanCount: number;
  spansTruncated: boolean;
  hasMoreTraces: boolean;
  nextCursor: string | null;
}

/** The bucketed counts returned by `GET /v1/projects/:projectId/traces/stats`. */
export interface TraceStatsRow {
  start_ms: number;
  end_ms: number;
  bucket_ms: number;
  buckets: Array<{
    bucket_start_ms: number;
    trace_count: number;
    error_trace_count: number;
  }>;
  issue_counts: {
    all: number;
    errors: number;
    guardrails: number;
  };
}

export interface FindingOccurrenceRow {
  conversationId: string;
  latestTraceId: string | null;
  detectionTimestamps: number[];
  trimmedDetectionCount: number;
}

export interface FindingWorkItemRow {
  provider: string;
  externalKey: string;
  url: string;
  status: string;
  syncStatus: string;
  lastError: string | null;
}

export interface FindingHandoffRow {
  provider: string;
  status: string;
  workItemId: string | null;
  lastError: string | null;
}

export interface FindingCausalRelationRow {
  rootFindingId: string;
  symptomFindingId: string;
  confidence: number;
  conversationId: string;
  analysisRevision: string;
}

export interface FindingReviewHistoryRow {
  id: string;
  findingId: string;
  reviewStatus: string;
  dismissalReason: string | null;
  note: string | null;
  reviewedAt: number;
}

/** The list shape returned by `GET /v1/projects/:projectId/diagnostics/findings`. */
export interface FindingListItemRow {
  id: string;
  title: string;
  summary: string | null;
  severity: string;
  diagnosticScore: number;
  diagnosticConfidence: number;
  categoryKey: string;
  categoryLabel: string;
  stage: string;
  reviewStatus: string;
  resolutionStatus: string;
  dismissalReason: string | null;
  admissionSource: string;
  rootCauseSummary: string | null;
  suggestedFix: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
  conversationOccurrences: FindingOccurrenceRow[];
  causalRelations: FindingCausalRelationRow[];
  handoff: FindingHandoffRow | null;
  workItem: FindingWorkItemRow | null;
}

/** The detail shape returned by `GET /v1/projects/:projectId/diagnostics/findings/:findingId`. */
export interface FindingRow extends FindingListItemRow {
  evidence: unknown[];
  evidenceWindow?: unknown;
  reviewHistory: FindingReviewHistoryRow[];
  metadata: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  reviewedAt: number | null;
  resolvedAt: number | null;
  regressedAt: number | null;
}

/** The facet counts returned by `GET /v1/projects/:projectId/diagnostics/findings/counts`. */
export interface FindingCountsRow {
  byQueue: { all: number; active: number; resolved: number; ignored: number };
  bySeverity: Record<string, number>;
  byStage: Record<string, number>;
  byTracker: Record<
    string,
    { total: number; inProgress: number; toVerify: number; failing: number }
  >;
}

/** The rule catalog returned by `GET /v1/projects/:projectId/diagnostics/rules`. */
export interface DiagnosticRuleRow {
  id: string;
  key: string;
  name: string;
  description: string;
  status: string;
  categoryKeys: string[];
  configuration?: Record<string, unknown>;
}

export interface TrajectoryToolCallOutlineRow {
  id: string | null;
  name: string | null;
}

export interface TrajectoryMessageOutlineRow {
  role: string;
  byteSize: number;
  preview: string | null;
  toolCalls: TrajectoryToolCallOutlineRow[];
}

export interface TrajectoryOperationOutlineRow {
  span_id: string;
  parent_span_id: string | null;
  name: string;
  status: string;
  started_at: number;
  finished_at: number | null;
  latency_ms: number | null;
  span_type: string | null;
  operation_name: string | null;
  agent_id: string | null;
  agent_name: string | null;
  workflow_name: string | null;
  model_id: string | null;
  provider: string | null;
  tool_name: string | null;
  tool_call_id: string | null;
  argumentsByteSize: number;
  resultByteSize: number;
}

export interface TrajectoryModelCallOutlineRow {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  operation_name: string | null;
  status: string;
  started_at: number;
  finished_at: number | null;
  latency_ms: number | null;
  provider: string | null;
  model_id: string | null;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  total_cost_usd: number;
}

export interface TrajectoryStepContentRefRow {
  currentSpan: { traceId: string; spanId: string };
  previousSpan: { traceId: string; spanId: string } | null;
}

export interface ConversationTrajectoryStepRow {
  step_number: number;
  model_call: TrajectoryModelCallOutlineRow;
  content_ref: TrajectoryStepContentRefRow;
  operations: TrajectoryOperationOutlineRow[];
  input_messages: TrajectoryMessageOutlineRow[];
  output_messages: TrajectoryMessageOutlineRow[];
}

export interface ConversationTrajectoryTurnRow {
  turn_number: number;
  steps: ConversationTrajectoryStepRow[];
}

/** The paginated trajectory returned by `GET /v1/projects/:projectId/conversations/:conversationId/trajectory`. */
export interface ConversationTrajectoryPageRow {
  turns: ConversationTrajectoryTurnRow[];
  traceGroups: Array<{
    traceId: string;
    rootSpanId: string | null;
    rootSpanName: string;
    startedAt: number;
    turnNumber: number;
  }>;
  spanSummaries: TraceSpanRow[];
  totalSpanCount: number;
  spansTruncated: boolean;
  pagination: {
    limit: number;
    nextCursor: string | null;
    prevCursor: string | null;
  };
}

export interface TrajectoryContentRow {
  input_messages: unknown[];
  output_messages: unknown[];
}

/** One observed application user aggregated by `GET /v1/projects/:projectId/observed-users`. */
export interface ObservedUserSummaryRow {
  user_id: string;
  user_hash: string | null;
  first_seen_at: number;
  last_seen_at: number;
  trace_count: number;
  conversation_count: number;
  span_count: number;
  error_span_count: number;
  status: string;
  environments: string[];
  models: string[];
  input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  total_tokens: number;
  total_cost_usd: number;
  first_ingested_at: number;
  last_ingested_at: number;
  updated_at: number;
}

export interface ObservedUserPage {
  users: ObservedUserSummaryRow[];
  nextCursor: string | null;
}

export interface FindingStatsRow {
  startMs: number;
  endMs: number;
  bucketMs: number;
  buckets: Array<{
    bucketStartMs: number;
    findingCount: number;
    highSeverityCount: number;
  }>;
}

export interface GuardrailStatsRow {
  range: { startMs: number; endMs: number };
  rules: Array<{
    pluginId: string;
    hitCount: number;
    traceCount: number;
  }>;
}

export interface ProjectSummaryRow {
  id: string;
  slug: string;
  name: string;
  role: string;
  activatedAt: number | null;
}

export interface TraceSpanKeyInput {
  traceId: string;
  spanId: string;
  startedAt?: number;
}

export interface TraceFilterInput {
  query?: string;
  statuses?: readonly string[];
  issue?: string;
  environments?: readonly string[];
  models?: readonly string[];
  filters?: readonly FilterCondition[];
}

export interface SearchTracesInput extends TraceFilterInput {
  limit: number;
  range?: string;
  cursor?: string;
}

export interface TraceStatsInput extends TraceFilterInput {
  range: string;
}

export interface ListConversationsInput {
  query?: string;
  limit: number;
  range?: string;
  cursor?: string;
  userId?: string;
  filters?: readonly FilterCondition[];
}

export interface FindingFilters {
  query?: string;
  severities?: readonly string[];
  trackers?: readonly string[];
  reviewStatus?: string;
  resolutionStatus?: string;
  queue?: string;
  stages?: readonly string[];
  minScore?: number;
  minConfidence?: number;
  lastSeenAfter?: number;
  lastSeenBefore?: number;
}

export interface ListFindingsInput extends FindingFilters {
  limit: number;
  cursor?: string;
}

export interface TracePage {
  traces: TraceSummaryRow[];
  nextCursor: string | null;
}

export interface ConversationPage {
  conversations: ConversationSummaryRow[];
  nextCursor: string | null;
}

export interface FindingPage {
  findings: FindingListItemRow[];
  nextCursor: string | null;
}

export interface ConversationTrajectoryInput {
  limit: number;
  cursor?: string;
  anchorTraceId?: string;
  anchorSpanId?: string;
}

export interface ListObservedUsersInput {
  limit: number;
  range?: string;
  cursor?: string;
  query?: string;
}

export interface FindingStatsInput extends FindingFilters {
  range: string;
}

export interface UpdateFindingInput {
  reviewStatus?: 'confirmed' | 'dismissed';
  dismissalReason?: string;
  resolutionStatus?: 'resolved' | 'unresolved';
}

export interface FindingHandoffInput {
  provider: string;
  destination?: Record<string, string>;
}

export interface FindingWorkItemSyncResponseRow {
  outcome: unknown;
  finding: FindingRow;
}

export interface DiagnosisRunInput {
  conversationId: string;
  lastActivityAt: number;
  traceIds?: readonly string[];
}

export interface RuleBackfillInput {
  startMs: number;
  endMs: number;
  maxConversations?: number;
}

export interface GuardrailStatsInput {
  range: string;
  pluginIds: readonly string[];
}

export interface ProvonClient {
  searchTraces(input: SearchTracesInput): Promise<TracePage>;
  getTrace(
    traceId: string,
    spanLimit: number,
    spanCursor?: string,
  ): Promise<TraceOverviewRow | null>;
  getSpan(
    traceId: string,
    spanId: string,
    startedAt?: number,
  ): Promise<Record<string, unknown> | null>;
  getSpans(
    keys: readonly TraceSpanKeyInput[],
  ): Promise<Array<{ traceId: string; spanId: string; span: Record<string, unknown> | null }>>;
  getTraceStats(input: TraceStatsInput): Promise<TraceStatsRow>;
  listConversations(input: ListConversationsInput): Promise<ConversationPage>;
  getConversation(
    conversationId: string,
    traceLimit: number,
    cursor?: string,
  ): Promise<ConversationSpanForestRow>;
  getConversationTrajectory(
    conversationId: string,
    input: ConversationTrajectoryInput,
  ): Promise<ConversationTrajectoryPageRow>;
  getTrajectoryContent(
    refs: readonly TrajectoryStepContentRefRow[],
  ): Promise<Record<string, TrajectoryContentRow>>;
  listObservedUsers(input: ListObservedUsersInput): Promise<ObservedUserPage>;
  getObservedUser(userId: string): Promise<ObservedUserSummaryRow | null>;
  listFindings(input: ListFindingsInput): Promise<FindingPage>;
  getFinding(findingId: string): Promise<FindingRow | null>;
  getFindingCounts(filters: FindingFilters): Promise<FindingCountsRow>;
  getFindingStats(input: FindingStatsInput): Promise<FindingStatsRow>;
  updateFinding(findingId: string, input: UpdateFindingInput): Promise<FindingRow>;
  createFindingHandoff(findingId: string, input: FindingHandoffInput): Promise<FindingRow>;
  syncFindingWorkItem(
    findingId: string,
    workItemId: string,
  ): Promise<FindingWorkItemSyncResponseRow>;
  runConversationDiagnosis(input: DiagnosisRunInput): Promise<Record<string, unknown>>;
  requestRuleBackfill(
    ruleId: string,
    input: RuleBackfillInput,
    idempotencyKey?: string,
  ): Promise<Record<string, unknown>>;
  getGuardrailStats(input: GuardrailStatsInput): Promise<GuardrailStatsRow>;
  listDiagnosticRules(): Promise<DiagnosticRuleRow[]>;
  getGuardrails(): Promise<GuardrailProfileRow>;
  getProject(): Promise<ProjectSummaryRow>;
  searchMemories(input: SearchMemoriesInput): Promise<MemorySearchResult>;
}

export interface MemoryRow {
  id: string;
  kind: string;
  title?: string | null;
  content: string;
  topics?: string[];
  confidence?: number;
  status?: string;
  createdAt?: number;
  updatedAt?: number;
  expiresAt?: number | null;
}

export interface SearchMemoriesInput {
  query?: string;
  kind?: string;
  limit?: number;
}

export interface MemorySearchResult {
  memories: MemoryRow[];
}

export class ProvonApiError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, options: { status?: number; code?: string } = {}) {
    super(message);
    this.name = 'ProvonApiError';
    this.status = options.status;
    this.code = options.code;
  }
}

const TRACE_SEARCH_TYPES = [
  'trace-id',
  'span-id',
  'user-id',
  'conversation-id',
  'span-name',
  'operation-name',
  'content',
  'input',
  'output',
].join(',');

interface TraceFilterCondition {
  type: 'arrayOptions';
  column: 'environments' | 'models';
  operator: 'any of';
  value: string[];
}

export function createProvonClient(
  config: ProvonMcpConfig,
  fetchImpl: typeof fetch = fetch,
): ProvonClient {
  let projectIdPromise: Promise<string> | undefined;

  async function request<T>(
    path: string,
    query: Record<string, string | undefined> = {},
    options: {
      notFoundAsNull?: boolean;
      method?: 'GET' | 'POST' | 'PATCH';
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ): Promise<T | null> {
    const url = new URL(`${config.apiUrl}${path}`);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') url.searchParams.set(key, value);
    }

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: options.method ?? 'GET',
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          accept: 'application/json',
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(options.headers ?? {}),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (error) {
      throw new ProvonApiError(requestFailureMessage(error, config));
    }

    const text = await response.text();
    if (response.status === 404 && options.notFoundAsNull) return null;

    const body = parseJson(text);
    if (!response.ok) {
      const error = apiError(body);
      throw new ProvonApiError(error.message ?? `Provon API returned ${response.status}.`, {
        status: response.status,
        ...(error.code ? { code: error.code } : {}),
      });
    }
    if (body instanceof InvalidJson) {
      throw new ProvonApiError('Provon API returned invalid JSON.', { status: response.status });
    }
    return body as T;
  }

  async function requestProject<T>(
    suffix: string,
    query: Record<string, string | undefined> = {},
    options: { notFoundAsNull?: boolean } = {},
  ): Promise<T | null> {
    const projectId = await resolveProjectId();
    return request<T>(`/v1/projects/${encodeURIComponent(projectId)}${suffix}`, query, options);
  }

  async function requestProjectBody<T>(
    suffix: string,
    query: Record<string, string | undefined> = {},
  ): Promise<T> {
    const body = await requestProject<T>(suffix, query);
    if (body === null) {
      throw new ProvonApiError('Provon API returned an empty response.');
    }
    return body;
  }

  async function requestProjectMutation<T>(
    suffix: string,
    payload: unknown,
    options: { method?: 'POST' | 'PATCH'; headers?: Record<string, string> } = {},
  ): Promise<T> {
    const projectId = await resolveProjectId();
    const body = await request<T>(
      `/v1/projects/${encodeURIComponent(projectId)}${suffix}`,
      {},
      {
        method: options.method ?? 'POST',
        body: payload,
        ...(options.headers ? { headers: options.headers } : {}),
      },
    );
    if (body === null) {
      throw new ProvonApiError('Provon API returned an empty response.');
    }
    return body;
  }

  async function resolveProjectId(): Promise<string> {
    if (config.projectId) return config.projectId;
    projectIdPromise ??= discoverProjectId().catch((error: unknown) => {
      projectIdPromise = undefined;
      throw error;
    });
    return projectIdPromise;
  }

  async function discoverProjectId(): Promise<string> {
    const projects = await request<Array<{ id?: unknown }>>('/v1/projects');
    if (!Array.isArray(projects) || projects.length === 0) {
      throw new ProvonApiError('The API key is not attached to a project. Set PROVON_PROJECT_ID.');
    }
    if (projects.length > 1) {
      throw new ProvonApiError('The API key can access multiple projects. Set PROVON_PROJECT_ID.');
    }
    const projectId = stringField(projects[0]?.['id']);
    if (!projectId) {
      throw new ProvonApiError('Provon did not return a project id. Set PROVON_PROJECT_ID.');
    }
    return projectId;
  }

  return {
    async searchTraces(input) {
      const filter = traceFilterParam(input);
      const page = await requestProject<{
        traces: TraceSummaryRow[];
        pagination?: { nextCursor?: string | null };
      }>('/traces', {
        ...(input.query ? { query: input.query, searchType: TRACE_SEARCH_TYPES } : {}),
        ...(input.range ? { range: input.range } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
        ...(input.statuses && input.statuses.length > 0 ? { level: input.statuses.join(',') } : {}),
        ...(input.issue ? { issue: input.issue } : {}),
        ...(filter ? { filter } : {}),
        limit: String(input.limit),
      });
      return {
        traces: page?.traces ?? [],
        nextCursor: page?.pagination?.nextCursor ?? null,
      };
    },

    async getTrace(traceId, spanLimit, spanCursor) {
      return requestProject<TraceOverviewRow>(
        `/traces/${encodeURIComponent(traceId)}`,
        {
          limit: String(spanLimit),
          ...(spanCursor ? { cursor: spanCursor } : {}),
        },
        { notFoundAsNull: true },
      );
    },

    async getSpan(traceId, spanId, startedAt) {
      return requestProject<Record<string, unknown>>(
        `/traces/${encodeURIComponent(traceId)}/spans/${encodeURIComponent(spanId)}`,
        startedAt === undefined ? {} : { startedAt: String(startedAt) },
        { notFoundAsNull: true },
      );
    },

    async getTraceStats(input) {
      const filter = traceFilterParam(input);
      return requestProjectBody<TraceStatsRow>('/traces/stats', {
        range: input.range,
        ...(input.query ? { query: input.query, searchType: TRACE_SEARCH_TYPES } : {}),
        ...(input.statuses && input.statuses.length > 0 ? { level: input.statuses.join(',') } : {}),
        ...(input.issue ? { issue: input.issue } : {}),
        ...(filter ? { filter } : {}),
      });
    },

    async listConversations(input) {
      const page = await requestProject<{
        conversations: ConversationSummaryRow[];
        pagination?: { nextCursor?: string | null };
      }>('/conversations', {
        limit: String(input.limit),
        ...(input.range ? { range: input.range } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
        ...(input.query ? { search: input.query } : {}),
        ...(input.userId ? { userId: input.userId } : {}),
        ...(input.filters && input.filters.length > 0
          ? { filter: JSON.stringify(input.filters) }
          : {}),
      });
      return {
        conversations: page?.conversations ?? [],
        nextCursor: page?.pagination?.nextCursor ?? null,
      };
    },

    async getConversation(conversationId, traceLimit, cursor) {
      return requestProjectBody<ConversationSpanForestRow>(
        `/conversations/${encodeURIComponent(conversationId)}/spans`,
        {
          traceLimit: String(traceLimit),
          ...(cursor ? { cursor } : {}),
        },
      );
    },

    async getConversationTrajectory(conversationId, input) {
      return requestProjectBody<ConversationTrajectoryPageRow>(
        `/conversations/${encodeURIComponent(conversationId)}/trajectory`,
        {
          limit: String(input.limit),
          ...(input.cursor ? { cursor: input.cursor } : {}),
          ...(input.anchorTraceId ? { anchorTraceId: input.anchorTraceId } : {}),
          ...(input.anchorSpanId ? { anchorSpanId: input.anchorSpanId } : {}),
        },
      );
    },

    async getTrajectoryContent(refs) {
      const page = await requestProjectMutation<{
        contents?: Record<string, TrajectoryContentRow>;
      }>('/trajectory/content', { refs });
      return page.contents ?? {};
    },

    async getSpans(keys) {
      return Promise.all(
        keys.map(async (key) => ({
          traceId: key.traceId,
          spanId: key.spanId,
          span: await requestProject<Record<string, unknown>>(
            `/traces/${encodeURIComponent(key.traceId)}/spans/${encodeURIComponent(key.spanId)}`,
            key.startedAt === undefined ? {} : { startedAt: String(key.startedAt) },
            { notFoundAsNull: true },
          ),
        })),
      );
    },

    async listObservedUsers(input) {
      const page = await requestProject<{
        users: ObservedUserSummaryRow[];
        pagination?: { nextCursor?: string | null };
      }>('/observed-users', {
        limit: String(input.limit),
        ...(input.range ? { range: input.range } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
        ...(input.query ? { search: input.query } : {}),
      });
      return {
        users: page?.users ?? [],
        nextCursor: page?.pagination?.nextCursor ?? null,
      };
    },

    async getObservedUser(userId) {
      return requestProject<ObservedUserSummaryRow>(
        `/observed-users/${encodeURIComponent(userId)}`,
        {},
        { notFoundAsNull: true },
      );
    },

    async listFindings(input) {
      const page = await requestProject<{
        findings: FindingListItemRow[];
        pagination?: { nextCursor?: string | null };
      }>('/diagnostics/findings', {
        ...findingFilterQuery(input),
        limit: String(input.limit),
        ...(input.cursor ? { cursor: input.cursor } : {}),
      });
      return {
        findings: page?.findings ?? [],
        nextCursor: page?.pagination?.nextCursor ?? null,
      };
    },

    async getFinding(findingId) {
      return requestProject<FindingRow>(
        `/diagnostics/findings/${encodeURIComponent(findingId)}`,
        {},
        { notFoundAsNull: true },
      );
    },

    async searchMemories(input) {
      return requestProjectBody<MemorySearchResult>('/memories/search', {
        ...(input.query ? { q: input.query } : {}),
        ...(input.kind ? { kind: input.kind } : {}),
        limit: String(input.limit ?? 20),
      });
    },

    async getFindingCounts(filters) {
      return requestProjectBody<FindingCountsRow>(
        '/diagnostics/findings/counts',
        findingFilterQuery(filters),
      );
    },

    async getFindingStats(input) {
      return requestProjectBody<FindingStatsRow>('/diagnostics/findings/stats', {
        ...findingFilterQuery(input),
        range: input.range,
      });
    },

    async updateFinding(findingId, input) {
      return requestProjectMutation<FindingRow>(
        `/diagnostics/findings/${encodeURIComponent(findingId)}`,
        input,
        { method: 'PATCH' },
      );
    },

    async createFindingHandoff(findingId, input) {
      return requestProjectMutation<FindingRow>(
        `/diagnostics/findings/${encodeURIComponent(findingId)}/handoffs`,
        input,
      );
    },

    async syncFindingWorkItem(findingId, workItemId) {
      return requestProjectMutation<FindingWorkItemSyncResponseRow>(
        `/diagnostics/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}/sync`,
        {},
      );
    },

    async runConversationDiagnosis(input) {
      return requestProjectMutation<Record<string, unknown>>('/diagnostics/analysis-runs', input);
    },

    async requestRuleBackfill(ruleId, input, idempotencyKey) {
      return requestProjectMutation<Record<string, unknown>>(
        `/diagnostics/rules/${encodeURIComponent(ruleId)}/backfill-requests`,
        input,
        idempotencyKey ? { headers: { 'idempotency-key': idempotencyKey } } : {},
      );
    },

    async getGuardrailStats(input) {
      return requestProjectBody<GuardrailStatsRow>('/traces/guardrail-stats', {
        range: input.range,
        pluginId: [...input.pluginIds].join(','),
      });
    },

    async listDiagnosticRules() {
      const page = await requestProjectBody<{ rules: DiagnosticRuleRow[] }>('/diagnostics/rules');
      return page.rules;
    },

    async getGuardrails() {
      const profile = await requestProject<GuardrailProfileRow>('/gateway/guardrails');
      return profile ?? { schema: 'provon.guardrails/v1', mode: 'enforce', rules: [] };
    },

    async getProject() {
      const projectId = await resolveProjectId();
      const projects = await request<ProjectSummaryRow[]>('/v1/projects');
      const project = projects?.find((candidate) => candidate.id === projectId);
      if (!project) {
        throw new ProvonApiError(
          `Project ${projectId} is not visible to this API key. Check PROVON_PROJECT_ID.`,
        );
      }
      return project;
    },
  };
}

function traceFilterParam(input: {
  environments?: readonly string[];
  models?: readonly string[];
  filters?: readonly FilterCondition[];
}): string | undefined {
  const conditions: Array<TraceFilterCondition | FilterCondition> = [];
  if (input.environments && input.environments.length > 0) {
    conditions.push({
      type: 'arrayOptions',
      column: 'environments',
      operator: 'any of',
      value: [...input.environments],
    });
  }
  if (input.models && input.models.length > 0) {
    conditions.push({
      type: 'arrayOptions',
      column: 'models',
      operator: 'any of',
      value: [...input.models],
    });
  }
  conditions.push(...(input.filters ?? []));
  return conditions.length === 0 ? undefined : JSON.stringify(conditions);
}

function findingFilterQuery(filters: FindingFilters): Record<string, string | undefined> {
  return {
    ...(filters.query ? { search: filters.query } : {}),
    ...(filters.severities && filters.severities.length > 0
      ? { severity: filters.severities.join(',') }
      : {}),
    ...(filters.trackers && filters.trackers.length > 0
      ? { tracker: filters.trackers.join(',') }
      : {}),
    ...(filters.reviewStatus ? { reviewStatus: filters.reviewStatus } : {}),
    ...(filters.resolutionStatus ? { resolutionStatus: filters.resolutionStatus } : {}),
    ...(filters.queue ? { queue: filters.queue } : {}),
    ...(filters.stages && filters.stages.length > 0 ? { stage: filters.stages.join(',') } : {}),
    ...(filters.minScore !== undefined ? { minDiagnosticScore: String(filters.minScore) } : {}),
    ...(filters.minConfidence !== undefined
      ? { minConfidence: String(filters.minConfidence) }
      : {}),
    ...(filters.lastSeenAfter !== undefined
      ? { lastSeenAfter: String(filters.lastSeenAfter) }
      : {}),
    ...(filters.lastSeenBefore !== undefined
      ? { lastSeenBefore: String(filters.lastSeenBefore) }
      : {}),
  };
}

class InvalidJson {}

function parseJson(text: string): unknown | InvalidJson {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return new InvalidJson();
  }
}

function apiError(body: unknown): { code?: string; message?: string } {
  if (!body || typeof body !== 'object' || body instanceof InvalidJson) return {};
  const record = body as Record<string, unknown>;
  const nested = record['error'];
  const source =
    nested && typeof nested === 'object' ? (nested as Record<string, unknown>) : record;
  return {
    code: stringField(source['code']) ?? stringField(record['error']),
    message: stringField(source['message']) ?? stringField(record['error']),
  };
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function requestFailureMessage(error: unknown, config: ProvonMcpConfig): string {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return `Provon did not respond within ${config.timeoutMs}ms.`;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return `Could not reach Provon at ${config.apiUrl}: ${detail}`;
}
