"""Guard route family API (sync and async)."""

from collections.abc import Mapping
from typing import Any, Optional

from .guard_runtime import AsyncGuardRuntime, GuardRuntime
from .types import (
    AgentInfo,
    GuardRequest,
    GuardVerdict,
    ProjectInstruction,
    RuntimeInfo,
    WorkspaceInfo,
)


class GuardAPI:
    """Sync implementation of the /v1/guard route family."""

    def __init__(self, client: Any, runtime: GuardRuntime) -> None:
        self._client = client
        self._runtime = runtime

    @property
    def failure_handling(self) -> str:
        """Client default used when on_failure is not passed per call."""
        return self._runtime.failure_handling

    def decide(
        self,
        request: GuardRequest,
        *,
        on_failure: Optional[str] = None,
        on_ask: Optional[str] = None,
        project_id: Optional[str] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
        record_decision: Optional[bool] = None,
    ) -> GuardVerdict:
        """Validate and send a guard request; return the final host verdict."""
        return self._runtime.decide(
            request,
            on_failure=on_failure,
            on_ask=on_ask,
            project_id=project_id,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
            headers=headers,
            timeout=timeout,
            record_decision=record_decision,
        )

    def decide_envelope(
        self,
        envelope: Mapping[str, Any],
        *,
        on_failure: Optional[str] = None,
        on_ask: Optional[str] = None,
        project_id: Optional[str] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
        record_decision: Optional[bool] = None,
    ) -> GuardVerdict:
        """Send an already assembled camelCase envelope through the same policy."""
        return self._runtime.decide_envelope(
            envelope,
            on_failure=on_failure,
            on_ask=on_ask,
            project_id=project_id,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
            headers=headers,
            timeout=timeout,
            record_decision=record_decision,
        )

    def session(
        self,
        *,
        conversation_id: str,
        store: Any = None,
        source: Optional[str] = None,
        runtime: Optional[RuntimeInfo] = None,
        agent: Optional[AgentInfo] = None,
        workspace: Optional[WorkspaceInfo] = None,
        project_instructions: Optional[list] = None,
    ) -> Any:
        """Create a conversation-scoped GuardSession on this client."""
        from .session import GuardSession

        return GuardSession(
            self._client,
            conversation_id,
            store=store,
            source=source,
            runtime=runtime,
            agent=agent,
            workspace=workspace,
            project_instructions=project_instructions,
        )


class AsyncGuardAPI:
    """Async implementation of the /v1/guard route family."""

    def __init__(self, client: Any, runtime: AsyncGuardRuntime) -> None:
        self._client = client
        self._runtime = runtime

    @property
    def failure_handling(self) -> str:
        return self._runtime.failure_handling

    async def decide(
        self,
        request: GuardRequest,
        *,
        on_failure: Optional[str] = None,
        on_ask: Optional[str] = None,
        project_id: Optional[str] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
        record_decision: Optional[bool] = None,
    ) -> GuardVerdict:
        return await self._runtime.decide(
            request,
            on_failure=on_failure,
            on_ask=on_ask,
            project_id=project_id,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
            headers=headers,
            timeout=timeout,
            record_decision=record_decision,
        )

    async def decide_envelope(
        self,
        envelope: Mapping[str, Any],
        *,
        on_failure: Optional[str] = None,
        on_ask: Optional[str] = None,
        project_id: Optional[str] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
        record_decision: Optional[bool] = None,
    ) -> GuardVerdict:
        return await self._runtime.decide_envelope(
            envelope,
            on_failure=on_failure,
            on_ask=on_ask,
            project_id=project_id,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
            headers=headers,
            timeout=timeout,
            record_decision=record_decision,
        )

    def session(
        self,
        *,
        conversation_id: str,
        store: Any = None,
        source: Optional[str] = None,
        runtime: Optional[RuntimeInfo] = None,
        agent: Optional[AgentInfo] = None,
        workspace: Optional[WorkspaceInfo] = None,
        project_instructions: Optional[list] = None,
    ) -> Any:
        from .session import AsyncGuardSession

        return AsyncGuardSession(
            self._client,
            conversation_id,
            store=store,
            source=source,
            runtime=runtime,
            agent=agent,
            workspace=workspace,
            project_instructions=project_instructions,
        )
