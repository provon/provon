"""Public request and response types for the Provon Python SDK."""

from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence, Union

Number = Union[int, float]

# ---------------------------------------------------------------------------
# Transcript and guard request
# ---------------------------------------------------------------------------


@dataclass
class TranscriptEntry:
    """One entry in the incremental guard delta."""

    kind: str
    text: Optional[str] = None
    source: Optional[str] = None
    name: Optional[str] = None
    call_id: Optional[str] = None
    arguments: Any = None
    is_error: Optional[bool] = None
    id: Optional[str] = None


def user_message(
    text: str,
    *,
    id: Optional[str] = None,
    source: str = "root_user",
) -> TranscriptEntry:
    """Build a user transcript entry whose source defaults to root_user."""
    return TranscriptEntry(kind="user", source=source, text=text, id=id)


def assistant_message(text: str, *, id: Optional[str] = None) -> TranscriptEntry:
    """Build an assistant transcript entry."""
    return TranscriptEntry(kind="assistant", text=text, id=id)


@dataclass
class McpTarget:
    server: str
    tool: Optional[str] = None
    connector: Optional[str] = None


@dataclass
class NetworkTarget:
    host: str
    protocol: Optional[str] = None
    trigger_call_id: Optional[str] = None
    port: Optional[int] = None


@dataclass
class ToolCall:
    """The exact pending action awaiting a decision."""

    kind: str
    name: str
    arguments: Any = None
    call_id: Optional[str] = None
    cwd: Optional[str] = None
    justification: Optional[str] = None
    arguments_truncated: Optional[bool] = None
    mcp: Optional[Union[McpTarget, Mapping[str, Any]]] = None
    network: Optional[Union[NetworkTarget, Mapping[str, Any]]] = None
    files: Optional[Sequence[str]] = None


@dataclass
class RuntimeInfo:
    sandbox_mode: Optional[str] = None
    approval_policy: Optional[str] = None
    network: Optional[str] = None


@dataclass
class AgentInfo:
    origin: Optional[str] = None
    delegation_depth: Optional[int] = None
    agent_name: Optional[str] = None
    agent_id: Optional[str] = None
    root_session_id: Optional[str] = None
    parent_session_id: Optional[str] = None


@dataclass
class WorkspaceInfo:
    cwd: str
    git_branch: Optional[str] = None
    git_head: Optional[str] = None


@dataclass
class ProjectInstruction:
    path: str
    text: str


@dataclass
class GuardRequest:
    """Input to POST /v1/guard."""

    conversation_id: str
    tool_call: Union[ToolCall, Mapping[str, Any]]
    delta: Optional[Sequence[Union[TranscriptEntry, Mapping[str, Any]]]] = None
    cursor: Optional[str] = None
    source: Optional[str] = None
    retained_user_instructions: Optional[Sequence[str]] = None
    is_compacted: Optional[bool] = None
    runtime: Optional[Union[RuntimeInfo, Mapping[str, Any]]] = None
    agent: Optional[Union[AgentInfo, Mapping[str, Any]]] = None
    workspace: Optional[Union[WorkspaceInfo, Mapping[str, Any]]] = None
    project_instructions: Optional[
        Sequence[Union[ProjectInstruction, Mapping[str, Any]]]
    ] = None


@dataclass
class SessionRequest:
    """GuardRequest without the fields owned by GuardSession."""

    tool_call: Union[ToolCall, Mapping[str, Any]]
    delta: Optional[Sequence[Union[TranscriptEntry, Mapping[str, Any]]]] = None
    source: Optional[str] = None
    is_compacted: Optional[bool] = None
    runtime: Optional[Union[RuntimeInfo, Mapping[str, Any]]] = None
    agent: Optional[Union[AgentInfo, Mapping[str, Any]]] = None
    workspace: Optional[Union[WorkspaceInfo, Mapping[str, Any]]] = None
    project_instructions: Optional[
        Sequence[Union[ProjectInstruction, Mapping[str, Any]]]
    ] = None


# ---------------------------------------------------------------------------
# Guard result
# ---------------------------------------------------------------------------


@dataclass
class Assessment:
    outcome: str
    risk_level: str
    user_authorization: str
    p_deny: float
    rationale: str


@dataclass
class RuleLocation:
    path: str
    start: Optional[Number] = None
    end: Optional[Number] = None


@dataclass
class RuleDetail:
    plugin_id: str
    action: str
    direction: str
    policy_id: Optional[str] = None
    category: Optional[str] = None
    metric: Optional[str] = None
    value: Optional[Number] = None
    limit: Optional[Number] = None
    reason: Optional[str] = None
    location: Optional[RuleLocation] = None


@dataclass
class EvaluationFailure:
    kind: str
    retryable: bool
    message: str


@dataclass
class GuardEvaluation:
    """The POST /v1/guard response projection."""

    evaluation_id: str
    status: str
    cursor: Optional[str]
    decision: str
    allowed: bool
    mode: str
    call_id: str
    action_hash: str
    matched: bool
    would_block: bool
    would_ask: bool
    decision_source: str
    assessment: Optional[Assessment]
    rule: Optional[RuleDetail]
    reason: Optional[str]
    failure: Optional[EvaluationFailure]
    duration_ms: Number
    not_evaluated_reason: Optional[str] = None


@dataclass
class GuardEnforcementError:
    code: str
    message: str
    status: Optional[int] = None


@dataclass
class GuardVerdict:
    """Final host decision returned by guard.decide."""

    decision: str
    allowed: bool
    failed: bool
    reason: Optional[str]
    evaluation: Optional[GuardEvaluation]
    error: Optional[GuardEnforcementError]


# ---------------------------------------------------------------------------
# Session state
# ---------------------------------------------------------------------------


@dataclass
class GuardSessionState:
    schema_version: int = 1
    cursor: Optional[str] = None
    delivered_ids: List[str] = field(default_factory=list)
    retained_instructions: List[str] = field(default_factory=list)
    next_sequence: int = 0
    compacted: bool = False


@dataclass
class GuardSessionRecord:
    revision: int
    state: GuardSessionState


# ---------------------------------------------------------------------------
# Memory
# ---------------------------------------------------------------------------


@dataclass
class MemoryCitation:
    conversation_id: str
    trace_id: Optional[str] = None
    span_id: Optional[str] = None
    evidence_ref: Optional[str] = None
    excerpt: Optional[str] = None


@dataclass
class MemoryRecord:
    id: str
    project_id: str
    rule_id: str
    kind: str
    status: str
    content: str
    topics: List[str]
    confidence: Number
    fingerprint: str
    citations: List[MemoryCitation]
    created_at: Number
    updated_at: Number
    revision: Number
    title: Optional[str] = None


@dataclass
class MemoryContext:
    context: Optional[str]
    memories: List[MemoryRecord]


@dataclass
class MemoryList:
    memories: List[MemoryRecord]


@dataclass
class MemorySyncEntry:
    kind: str
    content: str
    id: Optional[str] = None
    topics: Optional[Sequence[str]] = None
    confidence: Optional[Number] = None
    source: Optional[str] = None


@dataclass
class MemorySynced:
    id: str
    fingerprint: str


@dataclass
class MemorySyncResult:
    created: int
    updated: int
    upserted: int
    synced: List[MemorySynced]
    tombstoned_fingerprints: List[str]
    conflicted_fingerprints: List[str]


@dataclass
class MemoryDeleteResult:
    deleted: bool


# ---------------------------------------------------------------------------
# Traces
# ---------------------------------------------------------------------------


@dataclass
class TraceIngestResult:
    partial_success: Dict[str, Any]
    queued: bool
    job_id: str


@dataclass
class TracePagination:
    limit: int
    next_cursor: Optional[str]


@dataclass
class TraceSummary:
    trace_id: str
    root_span_id: Optional[str]
    root_span_name: str
    root_span_started_at: Optional[Number]
    started_at: Number
    finished_at: Optional[Number]
    duration_ms: Optional[Number]
    span_count: Number
    error_span_count: Number
    status: str
    user_id: Optional[str]
    user_hash: Optional[str]
    conversation_id: Optional[str]
    environments: List[str]
    types: List[str]
    models: List[str]
    providers: List[str]
    agents: List[str]
    workflows: List[str]
    guardrail_hits: Dict[str, Number]
    input_tokens: Number
    output_tokens: Number
    reasoning_output_tokens: Number
    cache_creation_input_tokens: Number
    cache_read_input_tokens: Number
    total_tokens: Number
    total_cost_usd: Number
    first_ingested_at: Number
    last_ingested_at: Number
    updated_at: Number
    input_preview: Optional[str]
    output_preview: Optional[str]


@dataclass
class TraceList:
    traces: List[TraceSummary]
    pagination: TracePagination


@dataclass
class TraceOverviewSummary:
    trace_id: str
    root_span_id: Optional[str]
    root_span_name: Optional[str]
    start_ms: Number
    end_ms: Number
    duration_ms: Number
    span_count: Number
    error_span_count: Number
    total_cost_usd: Optional[Number]
    environment: Optional[str]
    model_id: Optional[str]
    provider_name: Optional[str]
    span_type: Optional[str]
    user_id: Optional[str]
    conversation_id: Optional[str]
    input_preview: Optional[str]
    output_preview: Optional[str]


@dataclass
class TraceSpanSummary:
    trace_id: str
    span_id: str
    parent_span_id: Optional[str]
    name: str
    kind: str
    start_ms: Number
    end_ms: Number
    status: str
    input_cost_usd: Optional[Number]
    output_cost_usd: Optional[Number]
    reasoning_output_cost_usd: Optional[Number]
    cache_creation_input_cost_usd: Optional[Number]
    cache_read_input_cost_usd: Optional[Number]
    total_cost_usd: Optional[Number]
    input_tokens: Optional[Number]
    output_tokens: Optional[Number]
    reasoning_output_tokens: Optional[Number]
    cache_creation_input_tokens: Optional[Number]
    cache_read_input_tokens: Optional[Number]
    environment: Optional[str]
    model_id: Optional[str]
    provider_name: Optional[str]
    span_type: Optional[str]
    user_id: Optional[str]
    conversation_id: Optional[str]


@dataclass
class TraceOverview:
    summary: TraceOverviewSummary
    span_summaries: List[TraceSpanSummary]
    span_limit: Optional[Number] = None
    next_span_cursor: Optional[str] = None
    has_more_spans: Optional[bool] = None
    total_span_count: Optional[Number] = None


@dataclass
class TraceSpanEvent:
    name: str
    time_ms: Number
    attributes: Dict[str, Any]


@dataclass
class TraceSpan:
    user_id: Optional[str]
    conversation_id: Optional[str]
    trace_id: str
    span_id: str
    parent_span_id: Optional[str]
    name: str
    kind: str
    start_ms: Number
    end_ms: Number
    status: str
    attributes: Dict[str, Any]
    resource_attributes: Dict[str, Any]
    scope_name: Optional[str]
    events: List[TraceSpanEvent]
    user: Any = None
    gen_ai: Any = None


@dataclass
class TraceSpanList:
    spans: List[TraceSpan]
    pagination: TracePagination
