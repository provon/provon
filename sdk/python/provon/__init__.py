"""Provon official Python SDK.

The official client for the Provon public HTTP API. Methods are grouped by
HTTP route family: ``client.guard`` (POST /v1/guard and GuardSession),
``client.memories`` (/v1/memories...), and ``client.traces`` (/v1/traces...).

Example::

    from provon import GuardRequest, Provon, ToolCall, user_message

    client = Provon(api_key="pvk_...", failure_handling="closed")

    verdict = client.guard.decide(
        GuardRequest(
            conversation_id="conv_...",
            tool_call=ToolCall(
                kind="shell",
                name="bash",
                arguments={"command": "npm test"},
            ),
            delta=[user_message("Run the test suite")],
        )
    )
    if not verdict.allowed:
        raise RuntimeError(verdict.reason or "Blocked by Provon")
"""

from ._version import __version__
from .client import AsyncProvon, Provon
from .errors import ProvonError
from .session import (
    AsyncGuardSession,
    GuardSession,
    GuardSessionStore,
    MemoryGuardSessionStore,
)
from .types import (
    AgentInfo,
    Assessment,
    EvaluationFailure,
    GuardEnforcementError,
    GuardEvaluation,
    GuardRequest,
    GuardSessionRecord,
    GuardSessionState,
    GuardVerdict,
    McpTarget,
    MemoryCitation,
    MemoryContext,
    MemoryDeleteResult,
    MemoryList,
    MemoryRecord,
    MemorySyncEntry,
    MemorySyncResult,
    MemorySynced,
    NetworkTarget,
    ProjectInstruction,
    RuleDetail,
    RuleLocation,
    RuntimeInfo,
    SessionRequest,
    ToolCall,
    TraceIngestResult,
    TraceList,
    TraceOverview,
    TraceOverviewSummary,
    TracePagination,
    TraceSpan,
    TraceSpanEvent,
    TraceSpanList,
    TraceSpanSummary,
    TraceSummary,
    TranscriptEntry,
    WorkspaceInfo,
    assistant_message,
    user_message,
)

__all__ = [
    "Provon",
    "AsyncProvon",
    "ProvonError",
    "GuardSession",
    "AsyncGuardSession",
    "GuardSessionStore",
    "MemoryGuardSessionStore",
    "GuardSessionState",
    "GuardSessionRecord",
    "GuardRequest",
    "SessionRequest",
    "ToolCall",
    "TranscriptEntry",
    "McpTarget",
    "NetworkTarget",
    "RuntimeInfo",
    "AgentInfo",
    "WorkspaceInfo",
    "ProjectInstruction",
    "user_message",
    "assistant_message",
    "Assessment",
    "RuleLocation",
    "RuleDetail",
    "EvaluationFailure",
    "GuardEvaluation",
    "GuardEnforcementError",
    "GuardVerdict",
    "MemoryCitation",
    "MemoryRecord",
    "MemoryContext",
    "MemoryList",
    "MemorySyncEntry",
    "MemorySynced",
    "MemorySyncResult",
    "MemoryDeleteResult",
    "TraceIngestResult",
    "TracePagination",
    "TraceSummary",
    "TraceList",
    "TraceOverviewSummary",
    "TraceSpanSummary",
    "TraceOverview",
    "TraceSpanEvent",
    "TraceSpan",
    "TraceSpanList",
    "__version__",
]
