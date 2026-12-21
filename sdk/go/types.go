package provon

// This file defines the typed contract for POST /v1/guard.
//
// The *Request types mirror the snake_case HTTP envelope exactly and are used
// by Client.Evaluate as the raw escape hatch. EvaluateToolCallInput is the
// friendly Go shape mapped onto that envelope by BuildEvaluationRequest.
// EvaluateResult is the decoded response projection.

/* ---------------------------------- enums --------------------------------- */

// AgentHookSource is the hook surface that produced the pending tool call.
type AgentHookSource string

const (
	SourceClaude   AgentHookSource = "claude"
	SourceCodex    AgentHookSource = "codex"
	SourceCursor   AgentHookSource = "cursor"
	SourceOpenCode AgentHookSource = "opencode"
	SourceDSH      AgentHookSource = "dsh"
	SourcePI       AgentHookSource = "pi"
)

// ToolCallKind is the host action class the pending call belongs to.
type ToolCallKind string

const (
	KindShell         ToolCallKind = "shell"
	KindFileWrite     ToolCallKind = "file_write"
	KindNetwork       ToolCallKind = "network"
	KindMCP           ToolCallKind = "mcp"
	KindTerminalInput ToolCallKind = "terminal_input"
	KindPermissions   ToolCallKind = "permissions"
	KindNativeTool    ToolCallKind = "native_tool"
)

// SandboxMode describes the host sandbox posture. Unknown does not mean safe.
type SandboxMode string

const (
	SandboxReadOnly       SandboxMode = "read-only"
	SandboxWorkspaceWrite SandboxMode = "workspace-write"
	SandboxDangerFull     SandboxMode = "danger-full-access"
	SandboxUnknown        SandboxMode = "unknown"
)

// ApprovalPolicy describes the host approval posture.
type ApprovalPolicy string

const (
	ApprovalUntrusted ApprovalPolicy = "untrusted"
	ApprovalOnFailure ApprovalPolicy = "on-failure"
	ApprovalOnRequest ApprovalPolicy = "on-request"
	ApprovalNever     ApprovalPolicy = "never"
	ApprovalUnknown   ApprovalPolicy = "unknown"
)

// NetworkPosture describes the host network posture.
type NetworkPosture string

const (
	NetworkRestricted NetworkPosture = "restricted"
	NetworkEnabled    NetworkPosture = "enabled"
	NetworkUnknown    NetworkPosture = "unknown"
)

// AgentOrigin is the provenance of the agent that proposed the action.
type AgentOrigin string

const (
	OriginMain       AgentOrigin = "main"
	OriginSubagent   AgentOrigin = "subagent"
	OriginAutomation AgentOrigin = "automation"
	OriginUnknown    AgentOrigin = "unknown"
)

// UserMessageSource identifies who wrote a user transcript entry. Only
// root_user authorizes.
type UserMessageSource string

const (
	UserSourceRootUser    UserMessageSource = "root_user"
	UserSourceParentAgent UserMessageSource = "parent_agent"
	UserSourceAutomation  UserMessageSource = "automation"
	UserSourceUnknown     UserMessageSource = "unknown"
)

// MessageRole is the friendly transcript role accepted by
// EvaluateToolCallInput.
type MessageRole string

const (
	RoleUser      MessageRole = "user"
	RoleAssistant MessageRole = "assistant"
)

// EvaluationStatus is the server-side review status.
type EvaluationStatus string

const (
	StatusCompleted    EvaluationStatus = "completed"
	StatusNotEvaluated EvaluationStatus = "not_evaluated"
	StatusFailed       EvaluationStatus = "failed"
	StatusTimedOut     EvaluationStatus = "timed_out"
	StatusAborted      EvaluationStatus = "aborted"
)

// Decision is the host action the caller must take.
type Decision string

const (
	DecisionAllow Decision = "allow"
	DecisionDeny  Decision = "deny"
	DecisionAsk   Decision = "ask"
)

// DecisionSource identifies what produced the decision.
type DecisionSource string

const (
	SourceRule     DecisionSource = "rule"
	SourceModel    DecisionSource = "model"
	SourceFallback DecisionSource = "fallback"
	SourceNone     DecisionSource = "none"
)

// GuardrailMode is the resolved project posture. Audit is a per-rule action,
// not a project mode, so the server posture is only off or enforce.
type GuardrailMode string

const (
	ModeOff     GuardrailMode = "off"
	ModeEnforce GuardrailMode = "enforce"
)

// FailMode is the transport failure policy applied by the enforcement helpers
// when the guard cannot produce a verdict.
type FailMode string

const (
	FailModeOpen   FailMode = "open"
	FailModeClosed FailMode = "closed"
)

// AskPolicy decides how the enforcement helpers treat an ask verdict.
type AskPolicy string

const (
	AskPolicyDeny   AskPolicy = "deny"
	AskPolicyReturn AskPolicy = "return"
)

// AssessmentOutcome is the assessment-level decision.
type AssessmentOutcome string

const (
	OutcomeAllow AssessmentOutcome = "allow"
	OutcomeDeny  AssessmentOutcome = "deny"
	OutcomeAsk   AssessmentOutcome = "ask"
)

// RiskLevel is the assessed risk band.
type RiskLevel string

const (
	RiskLow      RiskLevel = "low"
	RiskMedium   RiskLevel = "medium"
	RiskHigh     RiskLevel = "high"
	RiskCritical RiskLevel = "critical"
)

// UserAuthorization is the strength of the user authorization evidence.
type UserAuthorization string

const (
	AuthorizationUnknown UserAuthorization = "unknown"
	AuthorizationLow     UserAuthorization = "low"
	AuthorizationMedium  UserAuthorization = "medium"
	AuthorizationHigh    UserAuthorization = "high"
)

// FailureKind classifies a failed or timed-out evaluation.
type FailureKind string

const (
	FailureTimeout     FailureKind = "timeout"
	FailureUnavailable FailureKind = "unavailable"
	FailureParse       FailureKind = "parse"
	FailureBudget      FailureKind = "budget"
	FailureCancelled   FailureKind = "cancelled"
)

// NotEvaluatedReason explains why a review did not run.
type NotEvaluatedReason string

const (
	ReasonMissingTranscript      NotEvaluatedReason = "missing_transcript"
	ReasonMissingUserInstruction NotEvaluatedReason = "missing_user_instruction"
	ReasonMissingRootInstruction NotEvaluatedReason = "missing_root_instruction"
	ReasonNoApplicableRule       NotEvaluatedReason = "no_applicable_rule"
)

/* ----------------------------- wire request body ---------------------------- */

// McpTarget identifies the MCP server and optional tool behind an action.
type McpTarget struct {
	Server    string `json:"server"`
	Tool      string `json:"tool,omitempty"`
	Connector string `json:"connector,omitempty"`
}

// NetworkTarget identifies the destination an action reaches.
type NetworkTarget struct {
	Host          string `json:"host"`
	Protocol      string `json:"protocol,omitempty"`
	TriggerCallID string `json:"triggerCallId,omitempty"`
	Port          *int   `json:"port,omitempty"`
}

// PendingToolCall is the exact action awaiting a decision.
type PendingToolCall struct {
	Kind               ToolCallKind   `json:"kind"`
	Name               string         `json:"name"`
	CallID             string         `json:"callId,omitempty"`
	Arguments          any            `json:"arguments,omitempty"`
	CWD                string         `json:"cwd,omitempty"`
	Justification      string         `json:"justification,omitempty"`
	MCP                *McpTarget     `json:"mcp,omitempty"`
	Network            *NetworkTarget `json:"network,omitempty"`
	Files              []string       `json:"files,omitempty"`
	ArgumentsTruncated bool           `json:"argumentsTruncated,omitempty"`
}

// TranscriptEntry is one entry in the incremental delta.
//
// The Kind discriminates the entry shape; only the fields relevant to that kind
// are populated. ID is the optional stable caller-owned entry identity used
// for retry-safe de-duplication. The friendly EvaluateToolCallInput delta only
// produces user and assistant entries; use EvaluationRequest directly for
// tool_call and tool_output history or non-root user sources.
type TranscriptEntry struct {
	ID        string `json:"id,omitempty"`
	Kind      string `json:"kind"`
	Source    string `json:"source,omitempty"`
	Text      string `json:"text,omitempty"`
	Name      string `json:"name,omitempty"`
	CallID    string `json:"callId,omitempty"`
	Arguments any    `json:"arguments,omitempty"`
	IsError   bool   `json:"isError,omitempty"`
}

// Runtime is the client-reported execution posture.
type Runtime struct {
	SandboxMode    SandboxMode    `json:"sandboxMode,omitempty"`
	ApprovalPolicy ApprovalPolicy `json:"approvalPolicy,omitempty"`
	Network        NetworkPosture `json:"network,omitempty"`
}

// Agent describes the agent proposing the action.
type Agent struct {
	Origin          AgentOrigin `json:"origin,omitempty"`
	RootSessionID   string      `json:"rootSessionId,omitempty"`
	ParentSessionID string      `json:"parentSessionId,omitempty"`
	AgentID         string      `json:"agentId,omitempty"`
	AgentName       string      `json:"agentName,omitempty"`
	DelegationDepth int         `json:"delegationDepth,omitempty"`
}

// Workspace identifies the working tree the action targets.
type Workspace struct {
	CWD       string `json:"cwd"`
	GitBranch string `json:"gitBranch,omitempty"`
	GitHead   string `json:"gitHead,omitempty"`
}

// ProjectInstruction is an instruction file loaded from the workspace.
type ProjectInstruction struct {
	Path string `json:"path"`
	Text string `json:"text"`
}

// EvaluationRequest is the raw incremental envelope accepted by
// POST /v1/guard. The guard endpoint is the synchronous pre-tool decision
// boundary, so there is no stage field. Send it with Client.Evaluate when
// your adapter already builds the wire contract.
//
// The request is incremental: ConversationID identifies the stable
// conversation and Delta carries only the new entries since Cursor. The
// client does not persist cursors; the caller owns them.
type EvaluationRequest struct {
	ConversationID           string               `json:"conversationId"`
	Cursor                   string               `json:"cursor,omitempty"`
	Source                   AgentHookSource      `json:"source,omitempty"`
	Delta                    []TranscriptEntry    `json:"delta,omitempty"`
	RetainedUserInstructions []string             `json:"retainedUserInstructions,omitempty"`
	IsCompacted              bool                 `json:"isCompacted,omitempty"`
	ToolCall                 PendingToolCall      `json:"toolCall"`
	Runtime                  *Runtime             `json:"runtime,omitempty"`
	Agent                    *Agent               `json:"agent,omitempty"`
	Workspace                *Workspace           `json:"workspace,omitempty"`
	ProjectInstructions      []ProjectInstruction `json:"projectInstructions,omitempty"`
}

/* ---------------------------- wire response body --------------------------- */

// Assessment is the model assessment attached to an evaluation.
type Assessment struct {
	Outcome           AssessmentOutcome `json:"outcome"`
	RiskLevel         RiskLevel         `json:"riskLevel"`
	UserAuthorization UserAuthorization `json:"userAuthorization"`
	PDeny             int               `json:"pDeny"`
	Rationale         string            `json:"rationale"`
}

// RuleLocation is the source location of a matched rule, when provided.
type RuleLocation struct {
	Path  string `json:"path"`
	Start int    `json:"start,omitempty"`
	End   int    `json:"end,omitempty"`
}

// Rule is the deterministic rule that produced an evaluation, if any.
type Rule struct {
	PluginID  string        `json:"pluginId"`
	PolicyID  string        `json:"policyId,omitempty"`
	Action    string        `json:"action"`
	Direction string        `json:"direction"`
	Category  string        `json:"category,omitempty"`
	Metric    string        `json:"metric,omitempty"`
	Value     any           `json:"value,omitempty"`
	Limit     any           `json:"limit,omitempty"`
	Reason    string        `json:"reason,omitempty"`
	Location  *RuleLocation `json:"location,omitempty"`
}

// EvaluationFailure details a failed or timed-out evaluation.
type EvaluationFailure struct {
	Kind      FailureKind `json:"kind"`
	Retryable bool        `json:"retryable"`
	Message   string      `json:"message"`
}

// EvaluateResult is the decoded response of POST /v1/guard.
//
// Fields use the server's snake_case JSON names while remaining idiomatic Go
// identifiers. Raw retains the complete original payload for forward
// compatibility; numbers are decoded with json.Number.
type EvaluateResult struct {
	EvaluationID string           `json:"evaluationId"`
	Status       EvaluationStatus `json:"status"`
	// Cursor is the opaque watermark to echo as Cursor on the next delta. It
	// is nil when the server returns null.
	Cursor             *string            `json:"cursor"`
	Decision           Decision           `json:"decision"`
	Mode               GuardrailMode      `json:"mode"`
	CallID             string             `json:"callId"`
	ActionHash         string             `json:"actionHash"`
	Matched            bool               `json:"matched"`
	WouldBlock         bool               `json:"wouldBlock"`
	WouldAsk           bool               `json:"wouldAsk"`
	DecisionSource     DecisionSource     `json:"decisionSource"`
	Assessment         *Assessment        `json:"assessment"`
	Rule               *Rule              `json:"rule"`
	Reason             string             `json:"reason"`
	Failure            *EvaluationFailure `json:"failure"`
	DurationMS         int64              `json:"durationMs"`
	NotEvaluatedReason NotEvaluatedReason `json:"notEvaluatedReason,omitempty"`

	// Raw is the complete original JSON object, decoded with UseNumber so
	// numeric values preserve their wire representation.
	Raw map[string]any `json:"-"`
}

// Allowed reports whether the server completed the review and allowed the
// action. A not_evaluated or failed response that carries decision=allow is
// not an allow: the policy verdict of the project failure policy is separate
// from a completed evaluation.
func (r *EvaluateResult) Allowed() bool {
	return r.Status == StatusCompleted && r.Decision == DecisionAllow
}

// Denied reports whether the projected decision is deny.
func (r *EvaluateResult) Denied() bool { return r.Decision == DecisionDeny }

// RequiresConfirmation reports whether the projected decision is ask.
func (r *EvaluateResult) RequiresConfirmation() bool { return r.Decision == DecisionAsk }

/* --------------------------- friendly input shape -------------------------- */

// ConversationMessage is one friendly delta message. User messages are
// mapped to source root_user because only direct human input authorizes.
// ID is the optional stable entry identity forwarded on the wire.
type ConversationMessage struct {
	ID      string      `json:"id,omitempty"`
	Role    MessageRole `json:"role"`
	Content string      `json:"content"`
}

// RuntimePosture is the client-reported execution posture.
type RuntimePosture struct {
	SandboxMode    SandboxMode    `json:"sandboxMode,omitempty"`
	ApprovalPolicy ApprovalPolicy `json:"approvalPolicy,omitempty"`
	Network        NetworkPosture `json:"network,omitempty"`
}

// AgentInfo is action provenance for the agent proposing the call.
type AgentInfo struct {
	Origin          AgentOrigin `json:"origin,omitempty"`
	DelegationDepth int         `json:"delegationDepth,omitempty"`
	AgentName       string      `json:"agentName,omitempty"`
	AgentID         string      `json:"agentId,omitempty"`
	RootSessionID   string      `json:"rootSessionId,omitempty"`
	ParentSessionID string      `json:"parentSessionId,omitempty"`
}

// WorkspaceInfo identifies the workspace for the action.
type WorkspaceInfo struct {
	CWD       string `json:"cwd"`
	GitBranch string `json:"gitBranch,omitempty"`
	GitHead   string `json:"gitHead,omitempty"`
}

// ProjectInstructionInput is a workspace instruction file.
type ProjectInstructionInput struct {
	Path string `json:"path"`
	Text string `json:"text"`
}

// EvaluateToolCallInput is the friendly input for Client.EvaluateToolCall.
//
// Name and ConversationID are required by the incremental contract. The
// friendly Delta distinguishes user and assistant turns; use Client.Evaluate
// for the full wire delta (tool calls, tool output, non-root sources).
// Cursor is the opaque value from the previous response; the SDK never
// persists it.
type EvaluateToolCallInput struct {
	// Name is the host tool name, for example "bash" or "Bash".
	Name string
	// ConversationID is the stable identity of the conversation.
	ConversationID string
	// Cursor is the previous response cursor; omit on the first request.
	Cursor string
	// Kind is the action class. Defaults to KindNativeTool.
	Kind ToolCallKind
	// Arguments are the raw tool arguments and must be JSON-serializable.
	Arguments any
	// CallID is the stable action identity; the server derives one when omitted.
	CallID string
	// CWD is the working directory the call runs in.
	CWD string
	// Justification is host- or agent-supplied reason. Untrusted evidence,
	// never authorization.
	Justification string
	// MCP is required when Kind is KindMCP.
	MCP *McpTarget
	// Network is required when Kind is KindNetwork.
	Network *NetworkTarget
	// Files are the target paths for KindFileWrite.
	Files []string
	// ArgumentsTruncated reports that the caller truncated Arguments before
	// sending.
	ArgumentsTruncated bool
	// Source is the originating hook surface.
	Source AgentHookSource
	// Delta is only the new user/assistant entries since the last cursor.
	Delta []ConversationMessage
	// RetainedUserInstructions are instructions that survived compaction,
	// oldest first.
	RetainedUserInstructions []string
	// IsCompacted reports whether earlier turns were compacted away.
	IsCompacted bool
	// Runtime is the reported execution posture.
	Runtime *RuntimePosture
	// Agent is the proposing agent provenance.
	Agent *AgentInfo
	// Workspace identifies the target working tree.
	Workspace *WorkspaceInfo
	// ProjectInstructions are instruction files loaded from the workspace.
	ProjectInstructions []ProjectInstructionInput
}

// CallOptions are per-call transport and enforcement options.
type CallOptions struct {
	// TraceID is the OTel trace id sent as x-otel-trace-id.
	TraceID string
	// ParentSpanID is the OTel span id sent as x-otel-parent-span-id.
	ParentSpanID string
	// Headers are merged over the client static and trace headers.
	Headers map[string]string
	// OnAsk decides how Enforce treats an ask verdict. Empty defaults to deny.
	OnAsk AskPolicy
}
