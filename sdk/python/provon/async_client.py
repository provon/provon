"""Asynchronous HTTP client for the Provon guardrail evaluation API."""

from typing import Any, Dict, List, Mapping, Optional, Sequence
from urllib.parse import quote, urlencode

import httpx

from ._version import __version__
from .client import (
    DEFAULT_BASE_URL,
    GUARD_PATH,
    _MAX_MEMORY_QUERY_CHARS,
    _MEMORY_CONTEXT_LAYERS,
    _MEMORY_CONTEXT_TIMEOUT,
    _VALID_FAIL_MODES,
    _build_envelope,
    _enforcement_from_error,
    _enforcement_from_result,
    _is_cursor_rejection,
)
from .errors import (
    ProvonAPIError,
    ProvonError,
    ProvonNetworkError,
    ProvonTimeout,
    parse_error_body,
)
from .models import EnforcementResult, EvaluateResult, MemoryContext


class AsyncProvon:
    """Asynchronous client mirroring :class:`provon.Provon`.

    Uses ``httpx.AsyncClient`` and exposes the same evaluate/enforce/memory
    methods as awaitables. Construction options match the synchronous client.
    """

    def __init__(
        self,
        api_key: str,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = 8.0,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        headers: Optional[Mapping[str, str]] = None,
        fail_mode: str = "open",
        record_decision: bool = True,
        project_id: Optional[str] = None,
    ) -> None:
        if not api_key or not isinstance(api_key, str):
            raise ProvonError("api_key is required.")
        if fail_mode not in _VALID_FAIL_MODES:
            raise ProvonError("fail_mode must be one of: open, closed.")
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._fail_mode = fail_mode
        self._record_decision = record_decision
        self._project_id = project_id
        self._static_headers = (
            {key: str(value) for key, value in headers.items()} if headers is not None else {}
        )
        default_headers = httpx.Headers(
            {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": f"provon-python/{__version__}",
            }
        )
        for key, value in self._static_headers.items():
            default_headers[key] = value
        self._default_headers = default_headers
        self._client = httpx.AsyncClient(
            base_url=self._base_url + "/",
            timeout=timeout,
            transport=transport,
            headers=default_headers,
        )

    @property
    def fail_mode(self) -> str:
        return self._fail_mode

    @property
    def project_id(self) -> Optional[str]:
        return self._project_id

    def _request_headers(
        self,
        *,
        headers: Optional[Mapping[str, str]],
        trace_id: Optional[str],
        parent_span_id: Optional[str],
    ) -> httpx.Headers:
        merged = httpx.Headers(self._default_headers)
        if trace_id:
            merged["x-otel-trace-id"] = str(trace_id)
        if parent_span_id:
            merged["x-otel-parent-span-id"] = str(parent_span_id)
        if headers is not None:
            for key, value in headers.items():
                merged[key] = str(value)
        if self._record_decision and "x-provon-record-decision" not in merged:
            merged["x-provon-record-decision"] = "1"
        return merged

    async def evaluate_tool_call(
        self,
        name: str,
        conversation_id: str,
        kind: str = "native_tool",
        arguments: Optional[Any] = None,
        call_id: Optional[str] = None,
        cwd: Optional[str] = None,
        justification: Optional[str] = None,
        cursor: Optional[str] = None,
        source: Optional[str] = None,
        delta: Optional[Sequence[Mapping[str, Any]]] = None,
        retained_user_instructions: Optional[Sequence[str]] = None,
        is_compacted: Optional[bool] = None,
        runtime: Optional[Dict[str, Any]] = None,
        agent: Optional[Dict[str, Any]] = None,
        workspace: Optional[Dict[str, Any]] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
        mcp: Optional[Mapping[str, Any]] = None,
        network: Optional[Mapping[str, Any]] = None,
        files: Optional[Sequence[str]] = None,
        arguments_truncated: Optional[bool] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
    ) -> EvaluateResult:
        envelope = _build_envelope(
            name=name,
            conversation_id=conversation_id,
            kind=kind,
            arguments=arguments,
            call_id=call_id,
            cwd=cwd,
            justification=justification,
            cursor=cursor,
            source=source,
            delta=delta,
            retained_user_instructions=retained_user_instructions,
            is_compacted=is_compacted,
            runtime=runtime,
            agent=agent,
            workspace=workspace,
            project_instructions=project_instructions,
            mcp=mcp,
            network=network,
            files=files,
            arguments_truncated=arguments_truncated,
        )
        return await self.evaluate(
            envelope,
            timeout=timeout,
            headers=headers,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
        )

    async def evaluate(
        self,
        envelope: Dict[str, Any],
        *,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
    ) -> EvaluateResult:
        request_headers = self._request_headers(
            headers=headers,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
        )
        try:
            response = await self._client.post(
                GUARD_PATH,
                json=envelope,
                timeout=self._timeout if timeout is None else timeout,
                headers=request_headers,
            )
        except httpx.TimeoutException as exc:
            raise ProvonTimeout(
                f"Provon request timed out after "
                f"{self._timeout if timeout is None else timeout} seconds."
            ) from exc
        except httpx.TransportError as exc:
            raise ProvonNetworkError(f"Provon request failed: {exc}") from exc

        if not response.is_success:
            raise self._api_error(response)
        try:
            payload = response.json()
        except ValueError as exc:
            raise ProvonError("Provon returned a response that is not valid JSON.") from exc
        if not isinstance(payload, dict):
            raise ProvonError("Provon returned an unexpected response payload.")
        return EvaluateResult.from_wire(payload)

    async def enforce_tool_call(
        self,
        name: str,
        conversation_id: str,
        kind: str = "native_tool",
        arguments: Optional[Any] = None,
        call_id: Optional[str] = None,
        cwd: Optional[str] = None,
        justification: Optional[str] = None,
        cursor: Optional[str] = None,
        source: Optional[str] = None,
        delta: Optional[Sequence[Mapping[str, Any]]] = None,
        retained_user_instructions: Optional[Sequence[str]] = None,
        is_compacted: Optional[bool] = None,
        runtime: Optional[Dict[str, Any]] = None,
        agent: Optional[Dict[str, Any]] = None,
        workspace: Optional[Dict[str, Any]] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
        mcp: Optional[Mapping[str, Any]] = None,
        network: Optional[Mapping[str, Any]] = None,
        files: Optional[Sequence[str]] = None,
        arguments_truncated: Optional[bool] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        on_ask: str = "deny",
    ) -> EnforcementResult:
        envelope = _build_envelope(
            name=name,
            conversation_id=conversation_id,
            kind=kind,
            arguments=arguments,
            call_id=call_id,
            cwd=cwd,
            justification=justification,
            cursor=cursor,
            source=source,
            delta=delta,
            retained_user_instructions=retained_user_instructions,
            is_compacted=is_compacted,
            runtime=runtime,
            agent=agent,
            workspace=workspace,
            project_instructions=project_instructions,
            mcp=mcp,
            network=network,
            files=files,
            arguments_truncated=arguments_truncated,
        )
        return await self.enforce(
            envelope,
            on_ask=on_ask,
            timeout=timeout,
            headers=headers,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
        )

    async def enforce(
        self,
        envelope: Dict[str, Any],
        *,
        on_ask: str = "deny",
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
    ) -> EnforcementResult:
        request_envelope = dict(envelope)
        options = {
            "timeout": timeout,
            "headers": headers,
            "trace_id": trace_id,
            "parent_span_id": parent_span_id,
        }
        try:
            try:
                result = await self.evaluate(request_envelope, **options)
            except ProvonAPIError as exc:
                if not (request_envelope.get("cursor") and _is_cursor_rejection(exc)):
                    raise
                retry_envelope = dict(request_envelope)
                retry_envelope.pop("cursor", None)
                result = await self.evaluate(retry_envelope, **options)
                request_envelope = retry_envelope
            return _enforcement_from_result(
                result,
                request_envelope,
                fail_mode=self._fail_mode,
                on_ask=on_ask,
            )
        except Exception as exc:
            return _enforcement_from_error(exc, fail_mode=self._fail_mode)

    async def memory_context(
        self,
        *,
        layer: str = "recall",
        query: Optional[str] = None,
        limit: Optional[int] = None,
        project_id: Optional[str] = None,
        timeout: float = _MEMORY_CONTEXT_TIMEOUT,
        headers: Optional[Mapping[str, str]] = None,
    ) -> Optional[MemoryContext]:
        resolved_project_id = project_id if project_id is not None else self._project_id
        if layer not in _MEMORY_CONTEXT_LAYERS:
            raise ProvonError("layer must be 'baseline' or 'recall'.")
        params = [("layer", layer)]
        if isinstance(query, str):
            trimmed_query = query.strip()[:_MAX_MEMORY_QUERY_CHARS]
            if trimmed_query:
                params.append(("q", trimmed_query))
        resolved_limit = limit if limit is not None else (8 if layer == "recall" else None)
        if resolved_limit is not None:
            params.append(("limit", str(resolved_limit)))
        if resolved_project_id:
            encoded_project_id = quote(str(resolved_project_id), safe="-_.!~*'()")
            path = f"/v1/projects/{encoded_project_id}/memories/context"
        else:
            path = "/v1/memories/context"
        url = f"{self._base_url}{path}?{urlencode(params)}"
        request_headers = httpx.Headers(
            {"Authorization": f"Bearer {self._api_key}", "Accept": "application/json"}
        )
        for key, value in self._static_headers.items():
            request_headers[key] = value
        if headers is not None:
            for key, value in headers.items():
                request_headers[key] = str(value)
        effective_timeout = _MEMORY_CONTEXT_TIMEOUT if timeout is None else timeout
        try:
            request = httpx.Request(
                "GET",
                url,
                headers=request_headers,
                extensions={"timeout": httpx.Timeout(effective_timeout).as_dict()},
            )
            response = await self._client.send(request)
            if not response.is_success:
                return None
            try:
                payload = response.json()
            except ValueError:
                return None
            if not isinstance(payload, dict):
                return None
            context = payload.get("context")
            if not isinstance(context, str) or not context.strip():
                context = None
            raw_memories = payload.get("memories")
            memories = (
                [item for item in raw_memories if isinstance(item, dict)]
                if isinstance(raw_memories, list)
                else []
            )
            return MemoryContext(context=context, memories=memories, raw=payload)
        except Exception:
            return None

    async def aclose(self) -> None:
        await self._client.aclose()

    async def __aenter__(self) -> "AsyncProvon":
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, traceback: Any) -> None:
        await self.aclose()

    @staticmethod
    def _api_error(response: httpx.Response) -> ProvonAPIError:
        try:
            body = response.json()
        except ValueError:
            body = None
        code, message, field = parse_error_body(body)
        if not message:
            message = f"Provon API request failed with HTTP {response.status_code}."
        return ProvonAPIError(
            status_code=response.status_code,
            message=message,
            code=code,
            field=field,
        )
