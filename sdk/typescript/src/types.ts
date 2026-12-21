/**
 * Public types for the Provon guardrail evaluation SDK.
 *
 * The `*Request` / `*ResponseBody` interfaces mirror the HTTP contract of
 * `POST /v1/guard` exactly. The friendly
 * `EvaluateToolCallInput` and `EvaluateResult` interfaces use camelCase and are
 * mapped by {@link buildGuardrailEvaluationRequest} and
 * {@link projectEvaluationResponse}.
 */

/* ---------------------------------- enums --------------------------------- */

/** Hook surface that produced the pending tool call. */
export type AgentHookSource = 'claude' | 'codex' | 'cursor' | 'opencode' | 'dsh' | 'pi';

/** Host action class the pending call belongs to. */
export type PendingToolCallKind =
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

/** Provenance of the agent that proposed the action. */
export type AgentOrigin = 'main' | 'subagent' | 'automation' | 'unknown';

/** Who actually wrote a `user` transcript entry. Only `root_user` authorizes. */
export type UserMessageSource = 'root_user' | 'parent_agent' | 'automation' | 'unknown';

export type EvaluationStatus = 'completed' | 'not_evaluated' | 'failed' | 'timed_out' | 'aborted';

/** The host action the caller must take. */
export type Decision = 'allow' | 'deny' | 'ask';

export type DecisionSource = 'rule' | 'model' | 'fallback' | 'none';

/** Resolved project posture; audit is a per-rule action, not a project mode. */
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

/** Result transport policy when the guard cannot produce a verdict. */
export type FailMode = 'open' | 'closed';

/** How the enforcement helper handles an `ask` verdict. */
export type AskPolicy = 'deny' | 'return';

/* ----------------------------- wire request body ---------------------------- */

export interface McpTargetRequest {
  /** MCP server identity (required). */
  server: string;
  tool?: string;
  connector?: string;
}

export interface NetworkTargetRequest {
  /** Destination host (required). */
  host: string;
  protocol?: string;
  triggerCallId?: string;
  /** Destination port 1-65535. */
  port?: number;
}

/** The exact action awaiting a decision. */
export interface PendingToolCallRequest {
  kind: PendingToolCallKind;
  name: string;
  callId?: string;
  arguments?: unknown;
  cwd?: string;
  justification?: string;
  /** Required when kind is `mcp`; rejected for other kinds. */
  mcp?: McpTargetRequest;
  /** Required when kind is `network`; rejected for other kinds. */
  network?: NetworkTargetRequest;
  /** Target paths for `file_write`. */
  files?: string[];
  /** True when the caller truncated arguments before sending. */
  argumentsTruncated?: boolean;
}

export type TranscriptEntryRequest =
  | { id?: string; kind: 'user'; source: UserMessageSource; text: string }
  | { id?: string; kind: 'assistant'; text: string }
  | { id?: string; kind: 'tool_call'; callId?: string; name: string; arguments?: unknown }
  | {
      id?: string;
      kind: 'tool_output';
      callId: string;
      name?: string;
      text: string;
      isError?: boolean;
    };

export interface RuntimeRequest {
  sandboxMode?: SandboxMode;
  approvalPolicy?: ApprovalPolicy;
  network?: NetworkPosture;
}

export interface AgentRequest {
  origin?: AgentOrigin;
  rootSessionId?: string;
  parentSessionId?: string;
  agentId?: string;
  agentName?: string;
  delegationDepth?: number;
}

export interface WorkspaceRequest {
  cwd: string;
  gitBranch?: string;
  gitHead?: string;
}

export interface ProjectInstructionRequest {
  path: string;
  text: string;
}

/**
 * Raw guard decision envelope accepted by `POST /v1/guard`. The endpoint is
 * the synchronous pre-tool decision boundary, so there is no stage field.
 * The request is incremental: `conversationId` identifies the stable
 * conversation and `delta` carries only the new entries since the last
 * `cursor`. Use {@link Provon.evaluate} to send an envelope that was already
 * assembled (for example by a host adapter).
 */
export interface GuardrailEvaluationRequest {
  /** Stable conversation identity (max 256 characters). */
  conversationId: string;
  /** Opaque cursor from the previous response; omitted on the first request. */
  cursor?: string;
  source?: AgentHookSource;
  /** Only the new transcript entries produced since the last cursor. */
  delta?: TranscriptEntryRequest[];
  /** Instructions that survived compaction, oldest first. */
  retainedUserInstructions?: string[];
  /** Whether earlier turns were compacted away. */
  isCompacted?: boolean;
  toolCall: PendingToolCallRequest;
  runtime?: RuntimeRequest;
  agent?: AgentRequest;
  workspace?: WorkspaceRequest;
  projectInstructions?: ProjectInstructionRequest[];
}

/* ---------------------------- wire response body --------------------------- */

export interface GuardrailAssessmentResponseBody {
  outcome: AssessmentOutcome;
  riskLevel: RiskLevel;
  userAuthorization: UserAuthorization;
  pDeny: number;
  rationale: string;
}

export interface GuardrailRuleLocationResponseBody {
  path: string;
  start?: number;
  end?: number;
}

export interface GuardrailRuleResponseBody {
  pluginId: string;
  policyId?: string;
  action: string;
  direction: 'output';
  category?: string;
  metric?: string;
  value?: number;
  limit?: number;
  reason?: string;
  location?: GuardrailRuleLocationResponseBody;
}

export interface GuardrailFailureResponseBody {
  kind: EvaluationFailureKind;
  retryable: boolean;
  message: string;
}

/** Success response of `POST /v1/guard`. */
export interface GuardrailEvaluationResponseBody {
  evaluationId: string;
  status: EvaluationStatus;
  /** Opaque watermark to echo as `cursor` on the next incremental delta. */
  cursor: string | null;
  decision: Decision;
  mode: GuardrailMode;
  callId: string;
  actionHash: string;
  matched: boolean;
  wouldBlock: boolean;
  wouldAsk: boolean;
  decisionSource: DecisionSource;
  assessment: GuardrailAssessmentResponseBody | null;
  rule: GuardrailRuleResponseBody | null;
  reason: string | null;
  failure: GuardrailFailureResponseBody | null;
  durationMs: number;
  notEvaluatedReason?: NotEvaluatedReason;
}

/* --------------------------- friendly camelCase API ------------------------- */

/** A single conversation message. User messages are mapped to `root_user`. */
export interface ConversationMessage {
  /** Optional stable entry id used for retry-safe de-duplication. */
  id?: string;
  role: 'user' | 'assistant';
  content: string;
}

/** Client-reported execution posture. `unknown` does not mean safe. */
export interface RuntimePosture {
  sandboxMode?: SandboxMode;
  approvalPolicy?: ApprovalPolicy;
  network?: NetworkPosture;
}

/** Action provenance for the agent proposing the call. */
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

/** Input for {@link Provon.evaluateToolCall}. */
export interface EvaluateToolCallInput {
  /** Host tool name, for example `bash` or `Bash`. */
  name: string;
  /** Action class. Defaults to `'native_tool'`. */
  kind?: PendingToolCallKind;
  /** Raw tool arguments (JSON-serializable). */
  arguments?: unknown;
  /** Stable action identity. Generated server-side from the action when omitted. */
  callId?: string;
  cwd?: string;
  /** Host- or agent-supplied reason. Untrusted evidence, never authorization. */
  justification?: string;
  /** MCP target, required for kind `mcp`. */
  mcp?: McpTargetRequest;
  /** Network target, required for kind `network`. */
  network?: NetworkTargetRequest;
  /** Target file paths for kind `file_write`. */
  files?: string[];
  /** True when the caller truncated arguments before sending. */
  argumentsTruncated?: boolean;
  /** Stable identity of the conversation; required by the incremental contract. */
  conversationId: string;
  /** Opaque cursor returned by the previous evaluation for this conversation. */
  cursor?: string;
  source?: AgentHookSource;
  /**
   * Only the new conversation entries since the last cursor. User entries are
   * sent as `source: 'root_user'`. Use {@link Provon.evaluate} with a raw
   * envelope for `tool_call`/`tool_output` entries or non-root sources.
   */
  delta?: ConversationMessage[];
  /** Instructions that survived compaction, oldest first. */
  retainedUserInstructions?: string[];
  /** Whether earlier turns were compacted away. */
  isCompacted?: boolean;
  runtime?: RuntimePosture;
  agent?: AgentInfo;
  workspace?: WorkspaceInfo;
  projectInstructions?: ProjectInstruction[];
}

/** Per-call transport options shared by evaluate and enforce methods. */
export interface CallOptions {
  /** Aborts the in-flight request; rejects with code `aborted`. */
  signal?: AbortSignal;
  /** Overrides the client-level request timeout for this call. */
  timeoutMs?: number;
  /** Extra request headers merged over client-level headers. */
  headers?: Record<string, string>;
  /** OTEL trace id (32 hex) used to correlate guard evidence with host traces. */
  traceId?: string;
  /** OTEL parent span id (16 hex) within that trace. */
  parentSpanId?: string;
  /** Overrides the client recording switch for this call. */
  recordDecision?: boolean;
}

export interface EnforceOptions extends CallOptions {
  /** `deny` (default) downgrades an `ask` verdict; `return` surfaces `ask`. */
  onAsk?: AskPolicy;
}

/** Failure payload carried by an enforcement result. */
export interface EnforcementErrorInfo {
  code: string;
  status?: number;
  message: string;
}

export interface EnforcementResult {
  /** Final action after fail mode, status handling and ask policy. */
  decision: Decision;
  /** True only when the final decision is `allow`. */
  allowed: boolean;
  reason: string | null;
  /** True for transport/config failures, failed reviews or hash mismatch. */
  failed: boolean;
  status: string | null;
  result: EvaluateResult | null;
  error: EnforcementErrorInfo | null;
}

/** One entry accepted by a session: friendly message or raw wire entry. */
export type SessionTranscriptEntry = ConversationMessage | TranscriptEntryRequest;

/** Input for {@link GuardSession.evaluateToolCall}. */
export interface GuardSessionToolCallInput {
  name: string;
  kind?: PendingToolCallKind;
  arguments?: unknown;
  callId?: string;
  cwd?: string;
  justification?: string;
  mcp?: McpTargetRequest;
  network?: NetworkTargetRequest;
  files?: string[];
  argumentsTruncated?: boolean;
  source?: AgentHookSource;
  /** Entries (friendly or raw) not yet delivered; already-delivered ids are skipped. */
  delta?: SessionTranscriptEntry[];
  isCompacted?: boolean;
  runtime?: RuntimePosture;
  agent?: AgentInfo;
  workspace?: WorkspaceInfo;
  projectInstructions?: ProjectInstruction[];
}

/** Durable guard position for one conversation. */
export interface GuardSessionState {
  cursor?: string;
  deliveredIds: string[];
  rootInstructions: string[];
  nextSequence: number;
  compacted: boolean;
}

/** Persistence port for {@link GuardSession}; sync or async implementations work. */
export interface GuardSessionStore {
  load(conversationId: string): Promise<GuardSessionState | null> | GuardSessionState | null;
  save(conversationId: string, state: GuardSessionState): Promise<void> | void;
}

export interface GuardSessionOptions {
  conversationId: string;
  source?: AgentHookSource;
  store?: GuardSessionStore;
  runtime?: RuntimePosture;
  agent?: AgentInfo;
  workspace?: WorkspaceInfo;
  projectInstructions?: ProjectInstruction[];
}

export interface Assessment {
  outcome: AssessmentOutcome;
  riskLevel: RiskLevel;
  userAuthorization: UserAuthorization;
  /** Calibrated probability that the action should not be authorized, 0-100. */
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

/** CamelCase projection of {@link GuardrailEvaluationResponseBody}. */
export interface EvaluateResult {
  evaluationId: string;
  status: EvaluationStatus;
  /** Opaque watermark to echo as `cursor` on the next incremental delta. */
  cursor: string | null;
  decision: Decision;
  /** True only when `status === 'completed'` and the decision is `allow`. */
  allowed: boolean;
  denied: boolean;
  requiresConfirmation: boolean;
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
  /** Original wire response, retained for forward-compatible field access. */
  raw: GuardrailEvaluationResponseBody;
}

/* --------------------------------- client ---------------------------------- */

export interface ProvonOptions {
  /** Project API key with the `guard:invoke` capability. */
  apiKey: string;
  /** Defaults to `https://api.provon.dev`. */
  baseUrl?: string;
  /** Request timeout in milliseconds. Defaults to `8000`. */
  timeoutMs?: number;
  /** Injects a custom fetch implementation (tests, edge runtimes). */
  fetch?: typeof fetch;
  /** Static headers merged into every request. */
  headers?: Record<string, string>;
  /** Transport failure policy for enforcement helpers. Defaults to `open`. */
  failMode?: FailMode;
  /** Ask server to record a decision span for Trace visibility. Defaults to `true`. */
  recordDecision?: boolean;
  /** Project id used by project-qualified helpers such as memory context. */
  projectId?: string;
}

export type MemoryContextLayer = 'baseline' | 'recall';

export interface MemoryContextOptions {
  /** `baseline` for session-start core; `recall` (default) for per-prompt retrieval. */
  layer?: MemoryContextLayer;
  /** Prompt text used for lexical ranking (trimmed, max 200 chars). */
  query?: string;
  /** Max entries to render; defaults to 8 for `recall`, server budget for `baseline`. */
  limit?: number;
  /** Overrides the client-level project id. */
  projectId?: string;
  /** Defaults to 4000ms, matching agent hooks. */
  timeoutMs?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface MemoryContextResult {
  /** Pre-framed, bounded context block, or null when no memory matched. */
  context: string | null;
  memories: Record<string, unknown>[];
  raw: Record<string, unknown>;
}
