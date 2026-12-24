/**
 * Provon TypeScript SDK 的公共类型。
 *
 * 请求与响应字段名与 Provon HTTP API 保持一致；仅 `memories.context` 的
 * `query` 映射到 HTTP 查询参数 `q`。
 */

import type { GuardSession } from './session.js';

/* --------------------------------- 基础值 --------------------------------- */

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

/* ---------------------------------- 枚举 ---------------------------------- */

export type AgentHookSource =
  | 'claude'
  | 'codex'
  | 'cursor'
  | 'opencode'
  | 'dsh'
  | 'pi'
  | 'codebuddy'
  | 'droid'
  | 'qwen'
  | 'qoder'
  | 'antigravity'
  | 'copilot'
  | 'omp'
  | 'hermes'
  | 'kimi'
  | 'zcode'
  | 'minimax'
  | 'trae'
  | 'workbuddy';

export type ToolCallKind =
  | 'shell'
  | 'file_write'
  | 'network'
  | 'mcp'
  | 'terminal_input'
  | 'permissions'
  | 'native_tool';

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access' | 'unknown';
export type ApprovalPolicy = 'untrusted' | 'on-failure' | 'on-request' | 'never' | 'unknown';
export type NetworkPosture = 'restricted' | 'enabled' | 'unknown';
export type AgentOrigin = 'main' | 'subagent' | 'automation' | 'unknown';
export type UserMessageSource = 'root_user' | 'parent_agent' | 'automation' | 'unknown';

export type EvaluationStatus = 'completed' | 'not_evaluated' | 'failed' | 'timed_out' | 'aborted';
export type Decision = 'allow' | 'deny' | 'ask';
export type DecisionSource = 'rule' | 'model' | 'fallback' | 'none';
export type GuardrailMode = 'off' | 'enforce';
export type AssessmentOutcome = 'allow' | 'deny' | 'ask';
export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';
export type UserAuthorization = 'unknown' | 'low' | 'medium' | 'high';
export type EvaluationFailureKind = 'timeout' | 'unavailable' | 'parse' | 'budget' | 'cancelled';
export type NotEvaluatedReason =
  | 'missing_transcript'
  | 'missing_user_instruction'
  | 'missing_root_instruction'
  | 'no_applicable_rule';

/** 请求级失败的宿主处理策略；`open` / `closed` 沿用 fail-mode 语义。 */
export type FailureHandling = 'throw' | 'open' | 'closed';

/** `ask` 决定的宿主策略。 */
export type AskPolicy = 'deny' | 'return';

/* -------------------------------- Transcript ------------------------------- */

export type TranscriptEntry =
  | { id?: string; kind: 'user'; source: UserMessageSource; text: string }
  | { id?: string; kind: 'assistant'; text: string }
  | { id?: string; kind: 'tool_call'; callId?: string; name: string; arguments?: JsonValue }
  | {
      id?: string;
      kind: 'tool_output';
      callId: string;
      name?: string;
      text: string;
      isError?: boolean;
    };

/* -------------------------------- Tool call -------------------------------- */

export interface McpTarget {
  server: string;
  tool?: string;
  connector?: string;
}

export interface NetworkTarget {
  host: string;
  protocol?: string;
  triggerCallId?: string;
  port?: number;
}

export type ToolCall = {
  name: string;
  arguments?: JsonValue;
  callId?: string;
  cwd?: string;
  justification?: string;
  argumentsTruncated?: boolean;
} & (
  | { kind: 'mcp'; mcp: McpTarget }
  | { kind: 'network'; network: NetworkTarget }
  | { kind: 'file_write'; files?: string[] }
  | { kind: Exclude<ToolCallKind, 'mcp' | 'network' | 'file_write'> }
);

/* --------------------------------- 请求上下文 ------------------------------- */

export interface RuntimeInfo {
  sandboxMode?: SandboxMode;
  approvalPolicy?: ApprovalPolicy;
  network?: NetworkPosture;
}

export interface AgentInfo {
  origin?: AgentOrigin;
  delegationDepth?: number;
  agentName?: string;
  agentId?: string;
  rootSessionId?: string;
  parentSessionId?: string;
}

export interface WorkspaceInfo {
  cwd: string;
  gitBranch?: string;
  gitHead?: string;
}

export interface ProjectInstruction {
  path: string;
  text: string;
}

export interface GuardRequest {
  conversationId: string;
  toolCall: ToolCall;
  delta?: TranscriptEntry[];
  cursor?: string;
  source?: AgentHookSource;
  retainedUserInstructions?: string[];
  isCompacted?: boolean;
  runtime?: RuntimeInfo;
  agent?: AgentInfo;
  workspace?: WorkspaceInfo;
  projectInstructions?: ProjectInstruction[];
}

/** GuardSession 自己维护 conversationId / cursor / retainedUserInstructions。 */
export type SessionRequest = Omit<
  GuardRequest,
  'conversationId' | 'cursor' | 'retainedUserInstructions'
>;

/* ---------------------------------- 选项 ---------------------------------- */

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export interface ProjectRequestOptions extends RequestOptions {
  /** 提供时走 /v1/projects/:projectId/... 的项目限定路由。 */
  projectId?: string;
}

export interface CallOptions extends ProjectRequestOptions {
  traceId?: string;
  parentSpanId?: string;
  recordDecision?: boolean;
}

export interface GuardOptions extends CallOptions {
  /** 默认 `'deny'`；`'return'` 保留 `ask`。 */
  onAsk?: AskPolicy;
  /** 覆盖客户端默认 `failureHandling`。 */
  onFailure?: FailureHandling;
}

export interface ClientOptions {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  headers?: Record<string, string>;
}

export interface ProvonOptions extends ClientOptions {
  /** 传输/API 失败默认处理，默认 `'throw'`。 */
  failureHandling?: FailureHandling;
  /** 请求服务端记录 guard 决策 span，默认 true。 */
  recordDecision?: boolean;
  /** 未显式传 store 的 GuardSession 共用的默认存储。 */
  sessionStore?: GuardSessionStore;
}

/* -------------------------------- Session 状态 ----------------------------- */

export interface GuardSessionState {
  schemaVersion: 1;
  cursor: string | null;
  deliveredIds: string[];
  retainedInstructions: string[];
  nextSequence: number;
  compacted: boolean;
}

export interface GuardSessionRecord {
  revision: number;
  state: GuardSessionState;
}

export interface GuardSessionStore {
  load(conversationId: string): Promise<GuardSessionRecord | null> | GuardSessionRecord | null;
  /**
   * 条件写：当前 revision 等于 expectedRevision 时保存并返回 true。
   * 首次创建传 null；revision 过期返回 false。
   */
  save(
    conversationId: string,
    state: GuardSessionState,
    expectedRevision: number | null,
  ): Promise<boolean> | boolean;
}

export interface GuardSessionOptions {
  conversationId: string;
  store?: GuardSessionStore;
  source?: AgentHookSource;
  runtime?: RuntimeInfo;
  agent?: AgentInfo;
  workspace?: WorkspaceInfo;
  projectInstructions?: ProjectInstruction[];
}

/* -------------------------------- Guard 结果 ------------------------------- */

export interface Assessment {
  outcome: AssessmentOutcome;
  riskLevel: RiskLevel;
  userAuthorization: UserAuthorization;
  pDeny: number;
  rationale: string;
}

export interface RuleLocation {
  path: string;
  start?: number;
  end?: number;
}

export interface RuleDetail {
  pluginId: string;
  policyId?: string;
  action: string;
  direction: 'output';
  category?: string;
  metric?: string;
  value?: number;
  limit?: number;
  reason?: string;
  location?: RuleLocation;
}

export interface EvaluationFailure {
  kind: EvaluationFailureKind;
  retryable: boolean;
  message: string;
}

/** `POST /v1/guard` 通过 hash 校验后的评估结果。 */
export interface GuardEvaluation {
  evaluationId: string;
  status: EvaluationStatus;
  cursor: string | null;
  decision: Decision;
  /** 仅当 status === 'completed' 且 decision === 'allow'。 */
  allowed: boolean;
  mode: GuardrailMode;
  callId: string;
  actionHash: string;
  matched: boolean;
  wouldBlock: boolean;
  wouldAsk: boolean;
  decisionSource: DecisionSource;
  assessment: Assessment | null;
  rule: RuleDetail | null;
  reason: string | null;
  failure: EvaluationFailure | null;
  durationMs: number;
  notEvaluatedReason?: NotEvaluatedReason;
}

export interface GuardEnforcementError {
  code: string;
  status?: number;
  message: string;
}

/** guard.decide 的最终结果。 */
export interface GuardVerdict {
  decision: Decision;
  allowed: boolean;
  failed: boolean;
  reason: string | null;
  evaluation: GuardEvaluation | null;
  error: GuardEnforcementError | null;
}

/* --------------------------------- Memory --------------------------------- */

export type MemoryKind =
  | 'user_preference'
  | 'project_convention'
  | 'architecture_decision'
  | 'environment_fact'
  | 'workflow';

export type MemoryStatus = 'active' | 'invalid';

export interface MemoryCitation {
  conversationId: string;
  traceId?: string;
  spanId?: string;
  evidenceRef?: string;
  excerpt?: string;
}

export interface MemoryRecord {
  id: string;
  projectId: string;
  ruleId: string;
  kind: MemoryKind;
  status: MemoryStatus;
  content: string;
  title?: string;
  topics: string[];
  confidence: number;
  fingerprint: string;
  citations: MemoryCitation[];
  createdAt: number;
  updatedAt: number;
  revision: number;
}

export type MemoryLayer = 'baseline' | 'recall';

export interface MemoryContextRequest {
  layer?: MemoryLayer;
  query?: string;
  limit?: number;
}

export interface MemoryListRequest {
  kind?: MemoryKind;
  status?: MemoryStatus | 'all';
  query?: string;
  limit?: number;
  offset?: number;
}

export interface MemorySearchRequest {
  kind?: MemoryKind;
  query?: string;
  limit?: number;
}

export interface MemorySyncEntry {
  id?: string;
  kind: MemoryKind;
  content: string;
  topics?: string[];
  confidence?: number;
  source?: string;
}

export interface MemorySyncRequest {
  entries: MemorySyncEntry[];
}

export interface MemorySyncResult {
  created: number;
  updated: number;
  upserted: number;
  synced: Array<{ id: string; fingerprint: string }>;
  tombstonedFingerprints: string[];
  conflictedFingerprints: string[];
}

export interface MemoryUpdateRequest {
  content?: string;
  title?: string | null;
  status?: MemoryStatus;
}

export interface MemoryDeleteResult {
  deleted: boolean;
}

export interface MemoryContext {
  context: string | null;
  memories: MemoryRecord[];
}

export interface MemoryList {
  memories: MemoryRecord[];
}

/* --------------------------------- Traces --------------------------------- */

export interface OtlpAnyValue {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string | number;
  doubleValue?: number;
  arrayValue?: { values?: OtlpAnyValue[] };
  kvlistValue?: { values?: OtlpKeyValue[] };
  bytesValue?: string;
}

export interface OtlpKeyValue {
  key?: string;
  value?: OtlpAnyValue;
}

export interface OtlpSpanEvent {
  name: string;
  timeUnixNano: string;
  attributes: OtlpKeyValue[];
}

export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  status: { code: number };
  attributes: OtlpKeyValue[];
  events?: OtlpSpanEvent[];
}

export interface OtlpScopeSpans {
  scope: { name: string };
  spans: OtlpSpan[];
}

export interface OtlpResourceSpans {
  resource: { attributes: OtlpKeyValue[] };
  scopeSpans: OtlpScopeSpans[];
}

export interface OtlpTraceExport {
  resourceSpans: OtlpResourceSpans[];
}

export interface IngestBytesOptions extends RequestOptions {
  contentType: 'application/json' | 'application/x-protobuf';
  contentEncoding?: 'identity' | 'gzip' | 'deflate';
}

export interface TraceIngestResult {
  partialSuccess: JsonObject;
  queued: boolean;
  jobId: string;
}

export type TraceSearchType =
  | 'trace-id'
  | 'span-id'
  | 'user-id'
  | 'conversation-id'
  | 'span-name'
  | 'operation-name'
  | 'content'
  | 'input'
  | 'output';

export type TraceLevelFilter = 'ok' | 'error' | 'unknown';

export interface TraceListRequest {
  limit?: number;
  cursor?: string;
  query?: string;
  searchType?: TraceSearchType | TraceSearchType[];
  level?: TraceLevelFilter | TraceLevelFilter[];
  issue?: 'errors' | 'guardrails';
  filter?: string;
  range?: string;
}

export interface TracePagination {
  limit: number;
  nextCursor: string | null;
}

export interface TraceSummary {
  trace_id: string;
  root_span_id: string | null;
  root_span_name: string;
  root_span_started_at: number | null;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  span_count: number;
  error_span_count: number;
  status: string;
  user_id: string | null;
  user_hash: string | null;
  conversation_id: string | null;
  environments: string[];
  types: string[];
  models: string[];
  providers: string[];
  agents: string[];
  workflows: string[];
  guardrail_hits: Record<string, number>;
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
  input_preview: string | null;
  output_preview: string | null;
}

export interface TraceList {
  traces: TraceSummary[];
  pagination: TracePagination;
}

export interface TraceOverviewRequest {
  limit?: number;
  cursor?: string;
}

export interface TraceOverviewSummary {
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
  inputPreview: string | null;
  outputPreview: string | null;
}

export type SpanKind = 'INTERNAL' | 'SERVER' | 'CLIENT' | 'PRODUCER' | 'CONSUMER';
export type SpanStatusCode = 'UNSET' | 'OK' | 'ERROR';

export interface TraceSpanSummary {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: SpanKind;
  startMs: number;
  endMs: number;
  status: SpanStatusCode;
  inputCostUsd: number | null;
  outputCostUsd: number | null;
  reasoningOutputCostUsd: number | null;
  cacheCreationInputCostUsd: number | null;
  cacheReadInputCostUsd: number | null;
  totalCostUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  cacheCreationInputTokens: number | null;
  cacheReadInputTokens: number | null;
  environment: string | null;
  modelId: string | null;
  providerName: string | null;
  spanType: string | null;
  userId: string | null;
  conversationId: string | null;
}

export interface TraceOverview {
  summary: TraceOverviewSummary;
  spanSummaries: TraceSpanSummary[];
  spanLimit?: number | null;
  nextSpanCursor?: string | null;
  hasMoreSpans?: boolean;
  totalSpanCount?: number;
}

export interface TraceSpansRequest {
  limit?: number;
  cursor?: string;
}

export interface TraceSpanEvent {
  name: string;
  time_ms: number;
  attributes: Record<string, JsonValue>;
}

export interface TraceSpan {
  user_id: string | null;
  conversation_id: string | null;
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  name: string;
  kind: SpanKind;
  start_ms: number;
  end_ms: number;
  status: SpanStatusCode;
  attributes: Record<string, JsonValue>;
  resource_attributes: Record<string, JsonValue>;
  scope_name: string | null;
  events: TraceSpanEvent[];
  user?: JsonValue | null;
  gen_ai?: JsonValue | null;
}

export interface TraceSpanList {
  spans: TraceSpan[];
  pagination: TracePagination;
}

/* ------------------------------- 命名空间 API ------------------------------- */

export interface GuardApi {
  readonly failureHandling: FailureHandling;

  /** POST /v1/guard（或项目限定路由）并返回最终宿主决定。 */
  decide(request: GuardRequest, options?: GuardOptions): Promise<GuardVerdict>;

  /** 已构造好的 JSON envelope 入口，执行同样的校验、hash 核对与策略。 */
  decideEnvelope(envelope: JsonObject, options?: GuardOptions): Promise<GuardVerdict>;

  /** 在同一 client 上创建会话辅助。 */
  session(options: GuardSessionOptions): GuardSession;
}

export interface MemoriesApi {
  /** GET /v1/memories/context */
  context(request?: MemoryContextRequest, options?: ProjectRequestOptions): Promise<MemoryContext>;

  /** GET /v1/memories */
  list(request?: MemoryListRequest, options?: ProjectRequestOptions): Promise<MemoryList>;

  /** GET /v1/memories/search */
  search(request?: MemorySearchRequest, options?: ProjectRequestOptions): Promise<MemoryList>;

  /** POST /v1/memories/sync */
  sync(request: MemorySyncRequest, options?: ProjectRequestOptions): Promise<MemorySyncResult>;

  /** GET /v1/memories/:memoryId */
  get(memoryId: string, options?: ProjectRequestOptions): Promise<MemoryRecord>;

  /** PATCH /v1/memories/:memoryId */
  update(
    memoryId: string,
    request: MemoryUpdateRequest,
    options?: ProjectRequestOptions,
  ): Promise<MemoryRecord>;

  /** DELETE /v1/memories/:memoryId */
  delete(memoryId: string, options?: ProjectRequestOptions): Promise<MemoryDeleteResult>;
}

export interface TracesApi {
  /** POST /v1/traces：发送 OTLP JSON。 */
  ingest(request: OtlpTraceExport, options?: RequestOptions): Promise<TraceIngestResult>;

  /** POST /v1/traces：发送已编码的 OTLP JSON / protobuf 字节。 */
  ingestBytes(body: Uint8Array, options: IngestBytesOptions): Promise<TraceIngestResult>;

  /** GET /v1/traces */
  list(request?: TraceListRequest, options?: ProjectRequestOptions): Promise<TraceList>;

  /** GET /v1/traces/:traceId */
  get(
    traceId: string,
    request?: TraceOverviewRequest,
    options?: ProjectRequestOptions,
  ): Promise<TraceOverview>;

  /** GET /v1/traces/:traceId/spans */
  spans(
    traceId: string,
    request?: TraceSpansRequest,
    options?: ProjectRequestOptions,
  ): Promise<TraceSpanList>;
}
