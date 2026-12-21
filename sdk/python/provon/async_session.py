"""Stateful incremental conversation session for the asynchronous SDK."""

import asyncio
from typing import Any, Dict, List, Mapping, Optional, Sequence

from .async_client import AsyncProvon
from .client import (
    _enforcement_from_error,
    _enforcement_from_result,
    _is_cursor_rejection,
)
from .errors import ProvonAPIError
from .models import EnforcementResult, EvaluateResult
from .session import GuardSession, _PreparedRequest, _copy_state


class AsyncGuardSession(GuardSession):
    """Async counterpart of :class:`provon.GuardSession`.

    Reuses the same state preparation/persistence helpers and store protocol,
    but awaits the asynchronous client methods.
    """

    def __init__(
        self,
        client: AsyncProvon,
        conversation_id: str,
        *,
        source: Optional[str] = None,
        store: Optional[Any] = None,
        runtime: Optional[Dict[str, Any]] = None,
        agent: Optional[Dict[str, Any]] = None,
        workspace: Optional[Dict[str, Any]] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
    ) -> None:
        super().__init__(
            client,  # type: ignore[arg-type]
            conversation_id,
            source=source,
            store=store,
            runtime=runtime,
            agent=agent,
            workspace=workspace,
            project_instructions=project_instructions,
        )
        self._async_lock: Optional[asyncio.Lock] = None

    def _serialize_lock(self) -> asyncio.Lock:
        if self._async_lock is None:
            self._async_lock = asyncio.Lock()
        return self._async_lock

    async def evaluate_tool_call(
        self,
        name: str,
        *,
        kind: str = "native_tool",
        arguments: Optional[Any] = None,
        call_id: Optional[str] = None,
        cwd: Optional[str] = None,
        justification: Optional[str] = None,
        mcp: Optional[Mapping[str, Any]] = None,
        network: Optional[Mapping[str, Any]] = None,
        files: Optional[Sequence[str]] = None,
        arguments_truncated: Optional[bool] = None,
        delta: Optional[Sequence[Mapping[str, Any]]] = None,
        is_compacted: Optional[bool] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        source: Optional[str] = None,
        runtime: Optional[Dict[str, Any]] = None,
        agent: Optional[Dict[str, Any]] = None,
        workspace: Optional[Dict[str, Any]] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
    ) -> EvaluateResult:
        async with self._serialize_lock():
            prepared = self._prepare(
                name=name,
                kind=kind,
                arguments=arguments,
                call_id=call_id,
                cwd=cwd,
                justification=justification,
                mcp=mcp,
                network=network,
                files=files,
                arguments_truncated=arguments_truncated,
                delta=delta,
                is_compacted=is_compacted,
                source=source,
                runtime=runtime,
                agent=agent,
                workspace=workspace,
                project_instructions=project_instructions,
            )
            result, _ = await self._evaluate_prepared_async(
                prepared,
                timeout=timeout,
                headers=headers,
                trace_id=trace_id,
                parent_span_id=parent_span_id,
            )
        return result

    async def enforce_tool_call(
        self,
        name: str,
        *,
        kind: str = "native_tool",
        arguments: Optional[Any] = None,
        call_id: Optional[str] = None,
        cwd: Optional[str] = None,
        justification: Optional[str] = None,
        mcp: Optional[Mapping[str, Any]] = None,
        network: Optional[Mapping[str, Any]] = None,
        files: Optional[Sequence[str]] = None,
        arguments_truncated: Optional[bool] = None,
        delta: Optional[Sequence[Mapping[str, Any]]] = None,
        is_compacted: Optional[bool] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        source: Optional[str] = None,
        runtime: Optional[Dict[str, Any]] = None,
        agent: Optional[Dict[str, Any]] = None,
        workspace: Optional[Dict[str, Any]] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
        on_ask: str = "deny",
    ) -> EnforcementResult:
        try:
            async with self._serialize_lock():
                prepared = self._prepare(
                    name=name,
                    kind=kind,
                    arguments=arguments,
                    call_id=call_id,
                    cwd=cwd,
                    justification=justification,
                    mcp=mcp,
                    network=network,
                    files=files,
                    arguments_truncated=arguments_truncated,
                    delta=delta,
                    is_compacted=is_compacted,
                    source=source,
                    runtime=runtime,
                    agent=agent,
                    workspace=workspace,
                    project_instructions=project_instructions,
                )
                result, envelope = await self._evaluate_prepared_async(
                    prepared,
                    timeout=timeout,
                    headers=headers,
                    trace_id=trace_id,
                    parent_span_id=parent_span_id,
                )
        except Exception as exc:
            return _enforcement_from_error(exc, fail_mode=self._client.fail_mode)
        return _enforcement_from_result(
            result,
            envelope,
            fail_mode=self._client.fail_mode,
            on_ask=on_ask,
        )

    async def _evaluate_prepared_async(
        self,
        prepared: _PreparedRequest,
        *,
        timeout: Optional[float],
        headers: Optional[Mapping[str, str]],
        trace_id: Optional[str],
        parent_span_id: Optional[str],
    ):
        envelope = prepared.envelope
        evaluate_options: Dict[str, Any] = {
            "timeout": timeout,
            "headers": headers,
            "trace_id": trace_id,
            "parent_span_id": parent_span_id,
        }
        had_cursor = bool(envelope.get("cursor"))
        try:
            result = await self._client.evaluate(envelope, **evaluate_options)
        except ProvonAPIError as exc:
            if not (had_cursor and _is_cursor_rejection(exc)):
                raise
            cleared = _copy_state(prepared.state, cursor=None)
            self._store.save(self._conversation_id, cleared)
            retry_envelope = dict(envelope)
            retry_envelope.pop("cursor", None)
            result = await self._client.evaluate(retry_envelope, **evaluate_options)
            self._persist(prepared, result, previous_cursor=None)
            return result, retry_envelope

        sent_cursor = envelope.get("cursor")
        previous_cursor = sent_cursor if isinstance(sent_cursor, str) else None
        self._persist(prepared, result, previous_cursor=previous_cursor)
        return result, envelope
