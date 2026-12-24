package provon

// Guard request/response types mirror the Provon HTTP API. Request fields use
// the API's camelCase JSON names; response fields keep their wire names.

/* ---------------------------------- enums --------------------------------- */

// AgentHookSource is the hook surface that produced the pending tool call.
type AgentHookSource string

const (
	SourceClaude      AgentHookSource = "claude"
	SourceCodex       AgentHookSource = "codex"
	SourceCursor      AgentHookSource = "cursor"
	SourceOpenCode    AgentHookSource = "opencode"
	SourceDSH         AgentHookSource = "dsh"
	SourcePI          AgentHookSource = "pi"
	SourceCodeBuddy   AgentHookSource = "codebuddy"
	SourceDroid       AgentHookSource = "droid"
	SourceQwen        AgentHookSource = "qwen"
	SourceQoder       AgentHookSource = "qoder"
	SourceAntigravity AgentHookSource = "antigravity"
	SourceCopilot     AgentHookSource = "copilot"
	SourceOMP         AgentHookSource = "omp"
	SourceHermes      AgentHookSource = "hermes"
	SourceKimi        AgentHookSource = "kimi"
	SourceZCode       AgentHookSource = "zcode"
	SourceMiniMax     AgentHookSource = "minimax"
	SourceTrae        AgentHookSource = "trae"
	SourceWorkbuddy   AgentHookSource = "workbuddy"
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

// FailureHandling is the client policy for request-level guard failures.
type FailureHandling string

const (
	// FailureThrow returns the request error (the default).
	FailureThrow FailureHandling = "throw"
	// FailureOpen turns a handled failure into allow with Failed=true.
	FailureOpen FailureHandling = "open"
	// FailureClosed turns a handled failure into deny with Failed=true.
	FailureClosed FailureHandling = "closed"
)

// AskPolicy decides how a guard decision treats a server ask.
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

// MemoryKind is the memory category assigned by a memory rule.
type MemoryKind string

const (
	MemoryKindUserPreference       MemoryKind = "user_preference"
	MemoryKindProjectConvention    MemoryKind = "project_convention"
	MemoryKindArchitectureDecision MemoryKind = "architecture_decision"
	MemoryKindEnvironmentFact      MemoryKind = "environment_fact"
	MemoryKindWorkflow             MemoryKind = "workflow"
)

// MemoryStatus is the lifecycle status of a memory record.
type MemoryStatus string

const (
	MemoryStatusActive  MemoryStatus = "active"
	MemoryStatusInvalid MemoryStatus = "invalid"
)

// MemoryLayer selects the bounded memory context layer.
type MemoryLayer string

const (
	MemoryLayerBaseline MemoryLayer = "baseline"
	MemoryLayerRecall   MemoryLayer = "recall"
)

// TraceSearchType selects the trace-list search field.
type TraceSearchType string

const (
	TraceSearchTraceID        TraceSearchType = "trace-id"
	TraceSearchSpanID         TraceSearchType = "span-id"
	TraceSearchUserID         TraceSearchType = "user-id"
	TraceSearchConversationID TraceSearchType = "conversation-id"
	TraceSearchSpanName       TraceSearchType = "span-name"
	TraceSearchOperationName  TraceSearchType = "operation-name"
	TraceSearchContent        TraceSearchType = "content"
	TraceSearchInput          TraceSearchType = "input"
	TraceSearchOutput         TraceSearchType = "output"
)

// TraceLevelFilter selects the trace-list status filter.
type TraceLevelFilter string

const (
	TraceLevelOK      TraceLevelFilter = "ok"
	TraceLevelError   TraceLevelFilter = "error"
	TraceLevelUnknown TraceLevelFilter = "unknown"
)

// SpanKind is a normalized OTel span kind.
type SpanKind string

const (
	SpanKindInternal SpanKind = "INTERNAL"
	SpanKindServer   SpanKind = "SERVER"
	SpanKindClient   SpanKind = "CLIENT"
	SpanKindProducer SpanKind = "PRODUCER"
	SpanKindConsumer SpanKind = "CONSUMER"
)

// SpanStatusCode is a normalized OTel span status.
type SpanStatusCode string

const (
	SpanStatusUnset SpanStatusCode = "UNSET"
	SpanStatusOK    SpanStatusCode = "OK"
	SpanStatusError SpanStatusCode = "ERROR"
)

/* --------------------------------- guard ---------------------------------- */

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

// ToolCall is the exact action awaiting a decision.
type ToolCall struct {
	Kind               ToolCallKind   `json:"kind"`
	Name               string         `json:"name"`
	Arguments          any            `json:"arguments"`
	CallID             string         `json:"callId,omitempty"`
	CWD                string         `json:"cwd,omitempty"`
	Justification      string         `json:"justification,omitempty"`
	ArgumentsTruncated bool           `json:"argumentsTruncated,omitempty"`
	MCP                *McpTarget     `json:"mcp,omitempty"`
	Network            *NetworkTarget `json:"network,omitempty"`
	Files              []string       `json:"files,omitempty"`
}

// TranscriptEntry is one entry in the incremental delta.
type TranscriptEntry struct {
	ID        string            `json:"id,omitempty"`
	Kind      string            `json:"kind"`
	Source    UserMessageSource `json:"source,omitempty"`
	Text      string            `json:"text,omitempty"`
	Name      string            `json:"name,omitempty"`
	CallID    string            `json:"callId,omitempty"`
	Arguments any               `json:"arguments,omitempty"`
	IsError   bool              `json:"isError,omitempty"`
}

// UserMessage builds a user transcript entry with source root_user by default.
func UserMessage(text string, options ...TranscriptOption) TranscriptEntry {
	entry := TranscriptEntry{Kind: "user", Source: UserSourceRootUser, Text: text}
	for _, option := range options {
		option(&entry)
	}
	return entry
}

// AssistantMessage builds an assistant transcript entry.
func AssistantMessage(text string, options ...TranscriptOption) TranscriptEntry {
	entry := TranscriptEntry{Kind: "assistant", Text: text}
	for _, option := range options {
		option(&entry)
	}
	return entry
}

// TranscriptOption configures a message helper.
type TranscriptOption func(*TranscriptEntry)

// WithEntryID sets the stable entry id on a message helper.
func WithEntryID(id string) TranscriptOption {
	return func(entry *TranscriptEntry) { entry.ID = id }
}

// WithMessageSource overrides the user message source.
func WithMessageSource(source UserMessageSource) TranscriptOption {
	return func(entry *TranscriptEntry) { entry.Source = source }
}

// RuntimeInfo is the client-reported execution posture.
type RuntimeInfo struct {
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

// WorkspaceInfo identifies the working tree the action targets.
type WorkspaceInfo struct {
	CWD       string `json:"cwd"`
	GitBranch string `json:"gitBranch,omitempty"`
	GitHead   string `json:"gitHead,omitempty"`
}

// ProjectInstruction is an instruction file loaded from the workspace.
type ProjectInstruction struct {
	Path string `json:"path"`
	Text string `json:"text"`
}

// GuardRequest is the argument to POST /v1/guard.
type GuardRequest struct {
	ConversationID           string               `json:"conversationId"`
	ToolCall                 ToolCall             `json:"toolCall"`
	Delta                    []TranscriptEntry    `json:"delta,omitempty"`
	Cursor                   string               `json:"cursor,omitempty"`
	Source                   AgentHookSource      `json:"source,omitempty"`
	RetainedUserInstructions []string             `json:"retainedUserInstructions,omitempty"`
	IsCompacted              bool                 `json:"isCompacted,omitempty"`
	Runtime                  *RuntimeInfo         `json:"runtime,omitempty"`
	Agent                    *AgentInfo           `json:"agent,omitempty"`
	Workspace                *WorkspaceInfo       `json:"workspace,omitempty"`
	ProjectInstructions      []ProjectInstruction `json:"projectInstructions,omitempty"`
}

// SessionRequest is a GuardRequest whose conversationId, cursor and retained
// user instructions are owned by GuardSession.
type SessionRequest struct {
	ToolCall            ToolCall             `json:"toolCall"`
	Delta               []TranscriptEntry    `json:"delta,omitempty"`
	Source              AgentHookSource      `json:"source,omitempty"`
	IsCompacted         bool                 `json:"isCompacted,omitempty"`
	Runtime             *RuntimeInfo         `json:"runtime,omitempty"`
	Agent               *AgentInfo           `json:"agent,omitempty"`
	Workspace           *WorkspaceInfo       `json:"workspace,omitempty"`
	ProjectInstructions []ProjectInstruction `json:"projectInstructions,omitempty"`
}

// RequestOptions are per-call transport options.
type RequestOptions struct {
	Headers map[string]string
}

// ProjectOptions are per-call transport options for project-qualified routes.
type ProjectOptions struct {
	ProjectID string
	Headers   map[string]string
}

// GuardOptions are per-call options for guard decisions.
type GuardOptions struct {
	OnFailure      FailureHandling
	OnAsk          AskPolicy
	ProjectID      string
	TraceID        string
	ParentSpanID   string
	Headers        map[string]string
	RecordDecision *bool
}

// GuardSessionOptions configures a GuardSession.
type GuardSessionOptions struct {
	ConversationID      string
	Store               GuardSessionStore
	Source              AgentHookSource
	Runtime             *RuntimeInfo
	Agent               *AgentInfo
	Workspace           *WorkspaceInfo
	ProjectInstructions []ProjectInstruction
}

/* ------------------------------ guard result ------------------------------ */

// Assessment is the model assessment attached to an evaluation.
type Assessment struct {
	Outcome           AssessmentOutcome
	RiskLevel         RiskLevel
	UserAuthorization UserAuthorization
	PDeny             int
	Rationale         string
}

// RuleLocation is the source location of a matched rule, when provided.
type RuleLocation struct {
	Path  string
	Start *int
	End   *int
}

// RuleDetail is the deterministic rule that produced an evaluation, if any.
type RuleDetail struct {
	PluginID  string
	PolicyID  string
	Action    string
	Direction string
	Category  string
	Metric    string
	Value     *float64
	Limit     *float64
	Reason    string
	Location  *RuleLocation
}

// EvaluationFailure details a failed or timed-out evaluation.
type EvaluationFailure struct {
	Kind      FailureKind
	Retryable bool
	Message   string
}

// GuardEvaluation is the decoded response of POST /v1/guard.
type GuardEvaluation struct {
	EvaluationID       string
	Status             EvaluationStatus
	Cursor             *string
	Decision           Decision
	Allowed            bool
	Mode               GuardrailMode
	CallID             string
	ActionHash         string
	Matched            bool
	WouldBlock         bool
	WouldAsk           bool
	DecisionSource     DecisionSource
	Assessment         *Assessment
	Rule               *RuleDetail
	Reason             string
	Failure            *EvaluationFailure
	DurationMS         int64
	NotEvaluatedReason NotEvaluatedReason
}

// GuardVerdict is the final host decision returned by guard.decide.
type GuardVerdict struct {
	Decision   Decision
	Allowed    bool
	Failed     bool
	Reason     string
	Evaluation *GuardEvaluation
	Error      *Error
}

/* -------------------------------- session --------------------------------- */

// GuardSessionState is the durable incremental position for one conversation.
type GuardSessionState struct {
	SchemaVersion        int      `json:"schemaVersion"`
	Cursor               *string  `json:"cursor"`
	DeliveredIDs         []string `json:"deliveredIds"`
	RetainedInstructions []string `json:"retainedInstructions"`
	NextSequence         int      `json:"nextSequence"`
	Compacted            bool     `json:"compacted"`
}

// GuardSessionRecord pairs a stored state with its compare-and-set revision.
type GuardSessionRecord struct {
	Revision int               `json:"revision"`
	State    GuardSessionState `json:"state"`
}

// GuardSessionStore persists session state with compare-and-set writes.
type GuardSessionStore interface {
	Load(conversationID string) (*GuardSessionRecord, error)
	// Save stores state only when the stored revision equals expectedRevision.
	// Pass nil for the first create. It returns false on a revision conflict.
	Save(conversationID string, state GuardSessionState, expectedRevision *int) (bool, error)
}

/* --------------------------------- memory --------------------------------- */

// MemoryCitation links a memory record back to conversation evidence.
type MemoryCitation struct {
	ConversationID string `json:"conversationId"`
	TraceID        string `json:"traceId,omitempty"`
	SpanID         string `json:"spanId,omitempty"`
	EvidenceRef    string `json:"evidenceRef,omitempty"`
	Excerpt        string `json:"excerpt,omitempty"`
}

// MemoryRecord is a project-scoped durable memory.
type MemoryRecord struct {
	ID          string           `json:"id"`
	ProjectID   string           `json:"projectId"`
	RuleID      string           `json:"ruleId"`
	Kind        MemoryKind       `json:"kind"`
	Status      MemoryStatus     `json:"status"`
	Content     string           `json:"content"`
	Title       string           `json:"title,omitempty"`
	Topics      []string         `json:"topics"`
	Confidence  float64          `json:"confidence"`
	Fingerprint string           `json:"fingerprint"`
	Citations   []MemoryCitation `json:"citations"`
	CreatedAt   int64            `json:"createdAt"`
	UpdatedAt   int64            `json:"updatedAt"`
	Revision    int64            `json:"revision"`
}

// MemoryContextRequest selects a bounded memory context layer.
type MemoryContextRequest struct {
	Layer MemoryLayer
	Query string
	Limit *int
}

// MemoryListRequest filters the project memory list.
type MemoryListRequest struct {
	Kind   MemoryKind
	Status string
	Query  string
	Limit  *int
	Offset *int
}

// MemorySearchRequest searches project memories.
type MemorySearchRequest struct {
	Kind  MemoryKind
	Query string
	Limit *int
}

// MemorySyncEntry is one memory upsert in a sync request.
type MemorySyncEntry struct {
	ID         string     `json:"id,omitempty"`
	Kind       MemoryKind `json:"kind"`
	Content    string     `json:"content"`
	Topics     []string   `json:"topics,omitempty"`
	Confidence *float64   `json:"confidence,omitempty"`
	Source     string     `json:"source,omitempty"`
}

// MemorySyncRequest is the body of POST /v1/memories/sync.
type MemorySyncRequest struct {
	Entries []MemorySyncEntry
}

// OptionalString distinguishes an omitted update field from an explicit null.
type OptionalString struct {
	Set   bool
	Value *string
}

// SomeString sets an optional string field to value.
func SomeString(value string) OptionalString {
	return OptionalString{Set: true, Value: &value}
}

// NullString sets an optional string field to JSON null.
func NullString() OptionalString {
	return OptionalString{Set: true}
}

// MemoryUpdateRequest patches a memory record.
type MemoryUpdateRequest struct {
	Content *string
	Title   OptionalString
	Status  MemoryStatus
}

// MemorySynced is one entry of a sync result.
type MemorySynced struct {
	ID          string `json:"id"`
	Fingerprint string `json:"fingerprint"`
}

// MemorySyncResult is returned by POST /v1/memories/sync.
type MemorySyncResult struct {
	Created                int
	Updated                int
	Upserted               int
	Synced                 []MemorySynced
	TombstonedFingerprints []string
	ConflictedFingerprints []string
}

// MemoryContext is the bounded project memory block for injection.
type MemoryContext struct {
	Context  *string        `json:"context"`
	Memories []MemoryRecord `json:"memories"`
}

// MemoryList is a list of project memories.
type MemoryList struct {
	Memories []MemoryRecord `json:"memories"`
}

// MemoryDeleteResult is returned by DELETE /v1/memories/:memoryId.
type MemoryDeleteResult struct {
	Deleted bool `json:"deleted"`
}

/* --------------------------------- traces --------------------------------- */

// OtlpTraceExport is an OTLP JSON trace export accepted by POST /v1/traces.
type OtlpTraceExport struct {
	ResourceSpans []OtlpResourceSpans `json:"resourceSpans"`
}

// OtlpResourceSpans groups spans for one resource.
type OtlpResourceSpans struct {
	Resource   OtlpResource     `json:"resource"`
	ScopeSpans []OtlpScopeSpans `json:"scopeSpans"`
}

// OtlpResource carries OTLP resource attributes.
type OtlpResource struct {
	Attributes []OtlpKeyValue `json:"attributes,omitempty"`
}

// OtlpScopeSpans groups spans for one instrumentation scope.
type OtlpScopeSpans struct {
	Scope OtlpScope  `json:"scope"`
	Spans []OtlpSpan `json:"spans"`
}

// OtlpScope identifies an instrumentation scope.
type OtlpScope struct {
	Name string `json:"name"`
}

// OtlpSpanStatus carries the numeric OTLP status code.
type OtlpSpanStatus struct {
	Code int `json:"code"`
}

// OtlpSpan is one OTLP span.
type OtlpSpan struct {
	TraceID           string          `json:"traceId"`
	SpanID            string          `json:"spanId"`
	ParentSpanID      string          `json:"parentSpanId,omitempty"`
	Name              string          `json:"name"`
	Kind              int             `json:"kind"`
	StartTimeUnixNano string          `json:"startTimeUnixNano"`
	EndTimeUnixNano   string          `json:"endTimeUnixNano"`
	Status            OtlpSpanStatus  `json:"status"`
	Attributes        []OtlpKeyValue  `json:"attributes,omitempty"`
	Events            []OtlpSpanEvent `json:"events,omitempty"`
}

// OtlpSpanEvent is one timed event on an OTLP span.
type OtlpSpanEvent struct {
	Name         string         `json:"name"`
	TimeUnixNano string         `json:"timeUnixNano"`
	Attributes   []OtlpKeyValue `json:"attributes,omitempty"`
}

// OtlpKeyValue is an OTLP attribute key/value pair.
type OtlpKeyValue struct {
	Key   string        `json:"key"`
	Value *OtlpAnyValue `json:"value,omitempty"`
}

// OtlpAnyValue is an OTLP attribute value.
type OtlpAnyValue struct {
	StringValue *string          `json:"stringValue,omitempty"`
	BoolValue   *bool            `json:"boolValue,omitempty"`
	IntValue    any              `json:"intValue,omitempty"`
	DoubleValue *float64         `json:"doubleValue,omitempty"`
	ArrayValue  *OtlpArrayValue  `json:"arrayValue,omitempty"`
	KvlistValue *OtlpKvlistValue `json:"kvlistValue,omitempty"`
	BytesValue  *string          `json:"bytesValue,omitempty"`
}

// OtlpArrayValue is an OTLP array attribute value.
type OtlpArrayValue struct {
	Values []OtlpAnyValue `json:"values,omitempty"`
}

// OtlpKvlistValue is an OTLP key-value list attribute value.
type OtlpKvlistValue struct {
	Values []OtlpKeyValue `json:"values,omitempty"`
}

// IngestBytesOptions configures IngestBytes.
type IngestBytesOptions struct {
	ContentType     string
	ContentEncoding string
	Headers         map[string]string
}

// TraceIngestResult is returned by POST /v1/traces.
type TraceIngestResult struct {
	PartialSuccess map[string]any `json:"partialSuccess"`
	Queued         bool           `json:"queued"`
	JobID          string         `json:"jobId"`
}

// TraceListRequest filters GET /v1/traces.
type TraceListRequest struct {
	Limit      *int
	Cursor     string
	Query      string
	SearchType []TraceSearchType
	Level      []TraceLevelFilter
	Issue      string
	Filter     string
	Range      string
}

// TraceOverviewRequest configures GET /v1/traces/:traceId.
type TraceOverviewRequest struct {
	Limit  *int
	Cursor string
}

// TraceSpansRequest configures GET /v1/traces/:traceId/spans.
type TraceSpansRequest struct {
	Limit  *int
	Cursor string
}

// TracePagination is the pagination block of trace list responses.
type TracePagination struct {
	Limit      int     `json:"limit"`
	NextCursor *string `json:"nextCursor"`
}

// TraceSummary is one trace row from GET /v1/traces.
type TraceSummary struct {
	TraceID                  string           `json:"trace_id"`
	RootSpanID               *string          `json:"root_span_id"`
	RootSpanName             string           `json:"root_span_name"`
	RootSpanStartedAt        *int64           `json:"root_span_started_at"`
	StartedAt                int64            `json:"started_at"`
	FinishedAt               *int64           `json:"finished_at"`
	DurationMS               *int64           `json:"duration_ms"`
	SpanCount                int64            `json:"span_count"`
	ErrorSpanCount           int64            `json:"error_span_count"`
	Status                   string           `json:"status"`
	UserID                   *string          `json:"user_id"`
	UserHash                 *string          `json:"user_hash"`
	ConversationID           *string          `json:"conversation_id"`
	Environments             []string         `json:"environments"`
	Types                    []string         `json:"types"`
	Models                   []string         `json:"models"`
	Providers                []string         `json:"providers"`
	Agents                   []string         `json:"agents"`
	Workflows                []string         `json:"workflows"`
	GuardrailHits            map[string]int64 `json:"guardrail_hits"`
	InputTokens              int64            `json:"input_tokens"`
	OutputTokens             int64            `json:"output_tokens"`
	ReasoningOutputTokens    int64            `json:"reasoning_output_tokens"`
	CacheCreationInputTokens int64            `json:"cache_creation_input_tokens"`
	CacheReadInputTokens     int64            `json:"cache_read_input_tokens"`
	TotalTokens              int64            `json:"total_tokens"`
	TotalCostUSD             float64          `json:"total_cost_usd"`
	FirstIngestedAt          int64            `json:"first_ingested_at"`
	LastIngestedAt           int64            `json:"last_ingested_at"`
	UpdatedAt                int64            `json:"updated_at"`
	InputPreview             *string          `json:"input_preview"`
	OutputPreview            *string          `json:"output_preview"`
}

// TraceList is the response of GET /v1/traces.
type TraceList struct {
	Traces     []TraceSummary  `json:"traces"`
	Pagination TracePagination `json:"pagination"`
}

// TraceOverviewSummary is the summary block of a trace overview.
type TraceOverviewSummary struct {
	TraceID        string   `json:"traceId"`
	RootSpanID     *string  `json:"rootSpanId"`
	RootSpanName   *string  `json:"rootSpanName"`
	StartMS        int64    `json:"startMs"`
	EndMS          int64    `json:"endMs"`
	DurationMS     int64    `json:"durationMs"`
	SpanCount      int64    `json:"spanCount"`
	ErrorSpanCount int64    `json:"errorSpanCount"`
	TotalCostUSD   *float64 `json:"totalCostUsd"`
	Environment    *string  `json:"environment"`
	ModelID        *string  `json:"modelId"`
	ProviderName   *string  `json:"providerName"`
	SpanType       *string  `json:"spanType"`
	UserID         *string  `json:"userId"`
	ConversationID *string  `json:"conversationId"`
	InputPreview   *string  `json:"inputPreview"`
	OutputPreview  *string  `json:"outputPreview"`
}

// TraceSpanSummary is one span summary in a trace overview.
type TraceSpanSummary struct {
	TraceID                   string         `json:"traceId"`
	SpanID                    string         `json:"spanId"`
	ParentSpanID              *string        `json:"parentSpanId"`
	Name                      string         `json:"name"`
	Kind                      SpanKind       `json:"kind"`
	StartMS                   int64          `json:"startMs"`
	EndMS                     int64          `json:"endMs"`
	Status                    SpanStatusCode `json:"status"`
	InputCostUSD              *float64       `json:"inputCostUsd"`
	OutputCostUSD             *float64       `json:"outputCostUsd"`
	ReasoningOutputCostUSD    *float64       `json:"reasoningOutputCostUsd"`
	CacheCreationInputCostUSD *float64       `json:"cacheCreationInputCostUsd"`
	CacheReadInputCostUSD     *float64       `json:"cacheReadInputCostUsd"`
	TotalCostUSD              *float64       `json:"totalCostUsd"`
	InputTokens               *int64         `json:"inputTokens"`
	OutputTokens              *int64         `json:"outputTokens"`
	ReasoningOutputTokens     *int64         `json:"reasoningOutputTokens"`
	CacheCreationInputTokens  *int64         `json:"cacheCreationInputTokens"`
	CacheReadInputTokens      *int64         `json:"cacheReadInputTokens"`
	Environment               *string        `json:"environment"`
	ModelID                   *string        `json:"modelId"`
	ProviderName              *string        `json:"providerName"`
	SpanType                  *string        `json:"spanType"`
	UserID                    *string        `json:"userId"`
	ConversationID            *string        `json:"conversationId"`
}

// TraceOverview is the response of GET /v1/traces/:traceId.
type TraceOverview struct {
	Summary        TraceOverviewSummary `json:"summary"`
	SpanSummaries  []TraceSpanSummary   `json:"spanSummaries"`
	SpanLimit      *int                 `json:"spanLimit,omitempty"`
	NextSpanCursor *string              `json:"nextSpanCursor,omitempty"`
	HasMoreSpans   *bool                `json:"hasMoreSpans,omitempty"`
	TotalSpanCount *int64               `json:"totalSpanCount,omitempty"`
}

// TraceSpanEvent is one event on a normalized trace span.
type TraceSpanEvent struct {
	Name       string         `json:"name"`
	TimeMS     int64          `json:"time_ms"`
	Attributes map[string]any `json:"attributes"`
}

// TraceSpan is one normalized span from GET /v1/traces/:traceId/spans.
type TraceSpan struct {
	UserID             *string          `json:"user_id"`
	ConversationID     *string          `json:"conversation_id"`
	TraceID            string           `json:"trace_id"`
	SpanID             string           `json:"span_id"`
	ParentSpanID       *string          `json:"parent_span_id"`
	Name               string           `json:"name"`
	Kind               SpanKind         `json:"kind"`
	StartMS            int64            `json:"start_ms"`
	EndMS              int64            `json:"end_ms"`
	Status             SpanStatusCode   `json:"status"`
	Attributes         map[string]any   `json:"attributes"`
	ResourceAttributes map[string]any   `json:"resource_attributes"`
	ScopeName          *string          `json:"scope_name"`
	Events             []TraceSpanEvent `json:"events"`
	User               any              `json:"user,omitempty"`
	GenAI              any              `json:"gen_ai,omitempty"`
}

// TraceSpanList is the response of GET /v1/traces/:traceId/spans.
type TraceSpanList struct {
	Spans      []TraceSpan     `json:"spans"`
	Pagination TracePagination `json:"pagination"`
}
