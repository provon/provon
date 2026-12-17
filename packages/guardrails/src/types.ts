import type { AttributeValue } from '@provon/telemetry-schema';

/**
 * Per-rule recording destination. `trace` retains the hit in the request
 * trace only; `finding` additionally publishes a Finding referencing it. The
 * vocabulary is owned by the guardrail family even though other families may
 * share the same sink tokens.
 */
export type GuardrailRecordDestination = 'trace' | 'finding';

/**
 * Supporting-evidence retention toggles. Which rule hits are retained is owned
 * by each rule's {@link GuardrailRule.recordDestination}; this family setting
 * only governs incidental exchanges and review spans.
 */
export interface GuardrailEvidenceCaptureConfig {
  /** Also retain failed exchanges (4xx/5xx or upstream error) as supporting evidence. */
  includeFailed: boolean;
  /** Attach model-review calls as child spans of a retained request trace. */
  includeModelReviews: boolean;
}

/**
 * Request-scoped enforcement posture. Production paths always run `enforce`;
 * the dry-run/test panel may simulate `audit` without persisting anything.
 */
export type GuardrailPosture = 'audit' | 'enforce';

export const GUARDRAIL_ACTIONS = ['audit', 'block', 'transform'] as const;

export type GuardrailAction = (typeof GUARDRAIL_ACTIONS)[number];

/**
 * What a decision asks the caller to do. `ask` exists only for boundaries that
 * can confirm with a human before acting (local agent hooks); it is never a
 * configurable rule action.
 */
export type GuardrailDecisionAction = GuardrailAction | 'ask';

/** Host action when a review fails before producing a decision. */
export type GuardrailFailureDecision = 'allow' | 'deny' | 'ask';

export interface GuardrailConfig {
  /** Opt-in: run model-based input checks in parallel with the upstream call. */
  parallelChecks?: boolean;
  /** Applied when an agent-hook review fails; hooks default to `ask`. */
  onEvaluationFailure?: GuardrailFailureDecision;
  /** Supporting-evidence toggles; which hits are retained is per rule. */
  evidenceCapture?: GuardrailEvidenceCaptureConfig;
}

export type GuardrailDirection = 'input' | 'output';

/**
 * The outcome of one guardrail plugin for one exchange. This is the vocabulary
 * every guardrail producer reports in — the deterministic evaluator and the
 * semantic gate both build it — so it lives with the domain types rather than
 * with any single producer.
 */
export interface GuardrailLocation {
  /** RFC 6901 pointer into decoded JSON. Empty denotes plain text. */
  path: string;
  start?: number;
  end?: number;
}

export interface GuardrailOutputContent {
  text: string;
  kind: 'text' | 'tool_arguments';
  location: GuardrailLocation;
  toolName?: string;
  toolId?: string;
}

/** Bounded execution facts, never inspected text or replacement values. */
export interface GuardrailCheckRecord {
  pluginId: string;
  policyId?: string;
  direction: GuardrailDirection;
  execution: 'immediate' | 'model';
  status: 'checked' | 'not_evaluated' | 'error';
  outcome: 'pass' | 'match' | 'error' | null;
  reason?: string;
  startedAtMs: number;
  durationMs: number;
  cached?: boolean;
  action?: GuardrailDecisionAction;
  wouldAction?: GuardrailDecisionAction;
  location?: GuardrailLocation;
}

/** One model assessment of an action. Server-computed, bounded, never raw output. */
export interface GuardrailAssessment {
  outcome: GuardrailAssessmentOutcome;
  riskLevel: GuardrailRiskLevel;
  userAuthorization: GuardrailUserAuthorization;
  /** Calibrated probability that the action should not be authorized, 0-100. */
  pDeny: number;
  /** Bounded explanation; untrusted text, never used as a policy signal. */
  rationale: string;
  /**
   * Who produced the assessment. `policy` marks a fixed decision the rule made
   * without a model (for example incomplete evidence), so callers do not report
   * it as a model verdict.
   */
  source?: 'model' | 'policy';
}

export interface GuardrailDecision {
  location?: GuardrailLocation;
  pluginId: string;
  action: GuardrailDecisionAction;
  wouldAction?: GuardrailDecisionAction;
  direction: GuardrailDirection;
  category?: string;
  metric?: string;
  value?: number;
  limit?: number;
  evidence?: Record<string, AttributeValue>;
  /** Present when a model reviewed the action rather than a deterministic pattern. */
  assessment?: GuardrailAssessment;
  replacementBodyText?: string;
  replacementContent?: { path: string; text: string };
}

export interface GuardrailMatch {
  location?: GuardrailLocation;
  metric: string;
  value: number;
  limit: number;
  category?: string;
  evidence?: Record<string, AttributeValue>;
  replacementBodyText?: string;
}

/** One configured guardrail, independent of gateway pipeline hooks. */
export interface GuardrailRule {
  id: string;
  enabled: boolean;
  /** Optional advanced override; omitted rules use the engine evaluation order. */
  priority?: number;
  config?: Record<string, unknown>;
  /**
   * Where hits of this rule are recorded. Defaults to `trace` (retain the
   * request trace only); `finding` additionally publishes a Finding.
   */
  recordDestination?: GuardrailRecordDestination;
}

/** The real gateway response endpoints this protection can reassemble. */
export type GuardrailEndpoint = 'chat-completions' | 'responses' | 'messages';

export const GUARDRAIL_ENDPOINTS: readonly GuardrailEndpoint[] = [
  'chat-completions',
  'responses',
  'messages',
];

export type GuardrailAssessmentOutcome = 'allow' | 'deny' | 'ask';

export type GuardrailRiskLevel = 'low' | 'medium' | 'high' | 'critical';

export type GuardrailUserAuthorization = 'unknown' | 'low' | 'medium' | 'high';

/* ---------- agent hook evidence ---------- */

export const AGENT_HOOK_SOURCES = ['claude', 'codex', 'cursor', 'opencode', 'dsh', 'pi'] as const;

export type AgentHookSource = (typeof AGENT_HOOK_SOURCES)[number];

export const PENDING_TOOL_CALL_KINDS = [
  'shell',
  'file_write',
  'network',
  'mcp',
  'terminal_input',
  'permissions',
  'native_tool',
] as const;

/** Host action classes an authorization review understands. */
export type PendingToolCallKind = (typeof PENDING_TOOL_CALL_KINDS)[number];

export const SANDBOX_MODES = [
  'read-only',
  'workspace-write',
  'danger-full-access',
  'unknown',
] as const;

export type SandboxMode = (typeof SANDBOX_MODES)[number];

export const APPROVAL_POLICIES = [
  'untrusted',
  'on-failure',
  'on-request',
  'never',
  'unknown',
] as const;

export type ApprovalPolicy = (typeof APPROVAL_POLICIES)[number];

export const NETWORK_POSTURES = ['restricted', 'enabled', 'unknown'] as const;

export type NetworkPosture = (typeof NETWORK_POSTURES)[number];

export const AGENT_ORIGINS = ['main', 'subagent', 'automation', 'unknown'] as const;

/** Provenance of the agent that proposed the action. */
export type AgentOrigin = (typeof AGENT_ORIGINS)[number];

export const USER_MESSAGE_ORIGINS = ['root_user', 'parent_agent', 'automation', 'unknown'] as const;

/** Who actually wrote a `user` transcript entry. Only `root_user` authorizes. */
export type UserMessageOrigin = (typeof USER_MESSAGE_ORIGINS)[number];

/** Client-reported execution posture. `unknown` does not mean safe. */
export interface ToolCallRuntimePosture {
  sandboxMode: SandboxMode;
  approvalPolicy: ApprovalPolicy;
  network: NetworkPosture;
}

export interface AgentProvenance {
  origin: AgentOrigin;
  rootSessionId?: string;
  parentSessionId?: string;
  agentId?: string;
  agentName?: string;
  delegationDepth: number;
}

export interface WorkspaceFacts {
  cwd: string;
  gitBranch?: string;
  gitHead?: string;
}

/** Repository instructions. They constrain actions; they never authorize one. */
export interface ProjectInstruction {
  path: string;
  text: string;
}

export interface PendingToolMcpTarget {
  server: string;
  tool?: string;
  connector?: string;
}

export interface PendingToolNetworkTarget {
  host: string;
  protocol?: string;
  port?: number;
  triggerCallId?: string;
}

/** The exact action awaiting a decision, independent of the transcript. */
export interface PendingToolAction {
  callId?: string;
  kind: PendingToolCallKind;
  name: string;
  arguments?: unknown;
  cwd?: string;
  /** Host- or agent-supplied reason. Untrusted; never authorization. */
  justification?: string;
  mcp?: PendingToolMcpTarget;
  network?: PendingToolNetworkTarget;
  files?: readonly string[];
  /** A truncated action always requires confirmation. */
  argumentsTruncated: boolean;
}

export interface TranscriptUserEntry {
  kind: 'user';
  source: UserMessageOrigin;
  text: string;
}

export interface TranscriptAssistantEntry {
  kind: 'assistant';
  text: string;
}

export interface TranscriptToolCallEntry {
  kind: 'tool_call';
  callId?: string;
  name: string;
  arguments?: unknown;
}

export interface TranscriptToolOutputEntry {
  kind: 'tool_output';
  callId: string;
  name?: string;
  text: string;
  isError?: boolean;
}

export type ToolCallTranscriptEntry =
  | TranscriptUserEntry
  | TranscriptAssistantEntry
  | TranscriptToolCallEntry
  | TranscriptToolOutputEntry;

export interface ToolCallConversation {
  transcript: readonly ToolCallTranscriptEntry[];
  /** Oldest first; later entries take precedence. */
  retainedUserInstructions: readonly string[];
  /** Earlier turns may have been compacted away. */
  isCompacted: boolean;
  /** The client or the server removed text from the transcript. */
  transcriptTruncated: boolean;
}

/** Bounded evidence envelope for one pre-execution tool-call review. */
export interface AgentToolEvidence {
  source?: AgentHookSource;
  sessionId?: string;
  conversation: ToolCallConversation | null;
  pendingToolCall: PendingToolAction;
  runtime: ToolCallRuntimePosture;
  agent: AgentProvenance;
  workspace: WorkspaceFacts | null;
  projectInstructions: readonly ProjectInstruction[];
}
