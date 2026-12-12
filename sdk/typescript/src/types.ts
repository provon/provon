/**
 * Public types for the Provon guardrail evaluation SDK.
 *
 * The `*Request` / `*ResponseBody` interfaces mirror the snake_case HTTP
 * contract of `POST /v1/guardrails/evaluate` exactly. The friendly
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

export type GuardrailMode = 'off' | 'audit' | 'enforce';

export type AssessmentOutcome = 'allow' | 'deny' | 'ask';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export type UserAuthorization = 'unknown' | 'low' | 'medium' | 'high';

export type EvaluationFailureKind = 'timeout' | 'unavailable' | 'parse' | 'budget' | 'cancelled';

export type NotEvaluatedReason =
  | 'missing_transcript'
  | 'missing_user_instruction'
  | 'missing_root_instruction'
  | 'no_applicable_rule';

/* ----------------------------- wire request body ---------------------------- */

/** The exact action awaiting a decision. */
export interface PendingToolCallRequest {
  kind: PendingToolCallKind;
  name: string;
  call_id?: string;
  arguments?: unknown;
  cwd?: string;
  justification?: string;
}

export type TranscriptEntryRequest =
  | { kind: 'user'; source: UserMessageSource; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool_call'; name: string; call_id?: string; arguments?: unknown }
  | {
      kind: 'tool_output';
      call_id: string;
      name?: string;
      text: string;
      is_error?: boolean;
    };

export interface ConversationRequest {
  transcript?: TranscriptEntryRequest[];
  retained_user_instructions?: string[];
  is_compacted?: boolean;
}

export interface RuntimeRequest {
  sandbox_mode?: SandboxMode;
  approval_policy?: ApprovalPolicy;
  network?: NetworkPosture;
}

export interface AgentRequest {
  origin?: AgentOrigin;
  root_session_id?: string;
  parent_session_id?: string;
  agent_id?: string;
  agent_name?: string;
  delegation_depth?: number;
}

export interface WorkspaceRequest {
  cwd: string;
  git_branch?: string;
  git_head?: string;
}

export interface ProjectInstructionRequest {
  path: string;
  text: string;
}

/**
 * Raw evaluation envelope accepted by the API. `stage` is always
 * `"pre_tool_use"` for this endpoint. Use {@link Provon.evaluate} to send an
 * envelope that was already assembled (for example by a host adapter).
 */
export interface GuardrailEvaluationRequest {
  stage: 'pre_tool_use';
  source?: AgentHookSource;
  session_id?: string;
  pending_tool_call: PendingToolCallRequest;
  conversation?: ConversationRequest;
  runtime?: RuntimeRequest;
  agent?: AgentRequest;
  workspace?: WorkspaceRequest;
  project_instructions?: ProjectInstructionRequest[];
}

/* ---------------------------- wire response body --------------------------- */

export interface GuardrailAssessmentResponseBody {
  outcome: AssessmentOutcome;
  risk_level: RiskLevel;
  user_authorization: UserAuthorization;
  p_deny: number;
  rationale: string;
}

export interface GuardrailRuleLocationResponseBody {
  path: string;
  start?: number;
  end?: number;
}

export interface GuardrailRuleResponseBody {
  plugin_id: string;
  policy_id?: string;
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

/** Success response of `POST /v1/guardrails/evaluate` (snake_case). */
export interface GuardrailEvaluationResponseBody {
  review_id: string;
  status: EvaluationStatus;
  decision: Decision;
  mode: GuardrailMode;
  call_id: string;
  action_hash: string;
  matched: boolean;
  would_block: boolean;
  would_ask: boolean;
  decision_source: DecisionSource;
  assessment: GuardrailAssessmentResponseBody | null;
  rule: GuardrailRuleResponseBody | null;
  reason: string | null;
  failure: GuardrailFailureResponseBody | null;
  duration_ms: number;
  not_evaluated_reason?: NotEvaluatedReason;
}

/* --------------------------- friendly camelCase API ------------------------- */

/** A single conversation message. User messages are mapped to `root_user`. */
export interface ConversationMessage {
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
  sessionId?: string;
  source?: AgentHookSource;
  /** Recent conversation. User entries are sent as `source: 'root_user'`. */
  transcript?: ConversationMessage[];
  /** Instructions that survived compaction, oldest first. */
  retainedUserInstructions?: string[];
  /** Whether earlier turns were compacted away. */
  isCompacted?: boolean;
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
  reviewId: string;
  status: EvaluationStatus;
  decision: Decision;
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
  /** Original snake_case response, retained for forward-compatible field access. */
  raw: GuardrailEvaluationResponseBody;
}

/* --------------------------------- client ---------------------------------- */

export interface ProvonOptions {
  /** Project API key with the `guardrails:evaluate` capability. */
  apiKey: string;
  /** Defaults to `https://api.provon.dev`. */
  baseUrl?: string;
  /** Request timeout in milliseconds. Defaults to `8000`. */
  timeoutMs?: number;
  /** Injects a custom fetch implementation (tests, edge runtimes). */
  fetch?: typeof fetch;
}
