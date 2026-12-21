"""Synchronous HTTP client for the Provon guardrail evaluation API."""

from typing import Any, Dict, List, Mapping, Optional, Sequence
from urllib.parse import quote, urlencode

import httpx

from ._version import __version__
from .action_hash import action_hash_for_tool_call
from .errors import (
    ProvonAPIError,
    ProvonError,
    ProvonNetworkError,
    ProvonTimeout,
    parse_error_body,
)
from .models import EnforcementResult, EvaluateResult, MemoryContext

DEFAULT_BASE_URL = "https://api.provon.dev"
GUARD_PATH = "/v1/guard"

# Friendly delta roles accepted by :meth:`Provon.evaluate_tool_call`.
_VALID_ROLES = ("user", "assistant")
# Raw wire delta entries pass through unchanged.
_RAW_DELTA_KINDS = ("user", "assistant", "tool_call", "tool_output")
_VALID_FAIL_MODES = ("open", "closed")
_FAILED_STATUSES = ("failed", "timed_out", "aborted")

_TOOL_TOO_LARGE_REASON = "Tool call is too large for guardrail evaluation."
_ACTION_MISMATCH_REASON = "Provon guard returned a decision for a different action."
_NOT_EVALUATED_REASON = "Guardrail evaluation did not run."
_CONFIRMATION_REASON = "Confirmation required before running this tool call."
_MEMORY_CONTEXT_TIMEOUT = 4.0
_MAX_MEMORY_QUERY_CHARS = 200
_MEMORY_CONTEXT_LAYERS = ("baseline", "recall")


def _friendly_delta_entry(message: Mapping[str, Any]) -> Dict[str, Any]:
    # Raw wire entries are copied as-is so callers can carry tool history and
    # non-root user sources through the same delta path.
    if message.get("kind") in _RAW_DELTA_KINDS:
        return dict(message)
    role = message.get("role")
    text = message.get("content", message.get("text", ""))
    if role == "user":
        # Only direct human input is authoritative. The friendly helper
        # attributes it to the root user by default.
        entry: Dict[str, Any] = {"kind": "user", "source": "root_user", "text": text}
    elif role == "assistant":
        entry = {"kind": "assistant", "text": text}
    else:
        raise ProvonError(
            "Unsupported delta role "
            f"{role!r}; expected one of: {', '.join(_VALID_ROLES)}."
        )
    # Stable caller-owned entry id enables retry-safe server de-duplication.
    entry_id = message.get("id")
    if isinstance(entry_id, str) and entry_id:
        entry["id"] = entry_id
    return entry


def _build_envelope(
    *,
    name: str,
    conversation_id: str,
    kind: str,
    arguments: Optional[Any],
    call_id: Optional[str],
    cwd: Optional[str],
    justification: Optional[str],
    cursor: Optional[str],
    source: Optional[str],
    delta: Optional[Sequence[Mapping[str, Any]]],
    retained_user_instructions: Optional[Sequence[str]],
    is_compacted: Optional[bool],
    runtime: Optional[Dict[str, Any]],
    agent: Optional[Dict[str, Any]],
    workspace: Optional[Dict[str, Any]],
    project_instructions: Optional[List[Dict[str, Any]]],
    mcp: Optional[Mapping[str, Any]] = None,
    network: Optional[Mapping[str, Any]] = None,
    files: Optional[Sequence[str]] = None,
    arguments_truncated: Optional[bool] = None,
) -> Dict[str, Any]:
    tool_call: Dict[str, Any] = {"kind": kind, "name": name}
    if call_id is not None:
        tool_call["callId"] = call_id
    if arguments is not None:
        tool_call["arguments"] = arguments
    if cwd is not None:
        tool_call["cwd"] = cwd
    if justification is not None:
        tool_call["justification"] = justification
    if mcp is not None:
        tool_call["mcp"] = dict(mcp)
    if network is not None:
        tool_call["network"] = dict(network)
    if files is not None:
        tool_call["files"] = list(files)
    if arguments_truncated is not None:
        tool_call["argumentsTruncated"] = bool(arguments_truncated)

    envelope: Dict[str, Any] = {
        "conversationId": conversation_id,
        "toolCall": tool_call,
    }
    if cursor is not None:
        envelope["cursor"] = cursor
    if source is not None:
        envelope["source"] = source
    if delta is not None:
        envelope["delta"] = [_friendly_delta_entry(message) for message in delta]
    if retained_user_instructions is not None:
        envelope["retainedUserInstructions"] = list(retained_user_instructions)
    if is_compacted is not None:
        envelope["isCompacted"] = is_compacted
    if runtime is not None:
        envelope["runtime"] = runtime
    if agent is not None:
        envelope["agent"] = agent
    if workspace is not None:
        envelope["workspace"] = workspace
    if project_instructions is not None:
        envelope["projectInstructions"] = project_instructions
    return envelope


def _is_cursor_rejection(error: BaseException) -> bool:
    return (
        isinstance(error, ProvonAPIError)
        and error.status_code == 400
        and error.code == "INVALID_GUARD_REQUEST"
        and error.field == "cursor"
    )


def _enforcement_from_error(
    error: BaseException,
    *,
    fail_mode: str,
) -> EnforcementResult:
    if isinstance(error, ProvonAPIError):
        if error.status_code in (401, 403):
            return EnforcementResult(
                decision="deny",
                reason=str(error),
                failed=True,
                error=error,
            )
        if error.status_code == 413:
            message = str(error)
            reason = (
                _TOOL_TOO_LARGE_REASON
                if not message or message == "Provon API request failed with HTTP 413."
                else message
            )
            return EnforcementResult(
                decision="deny",
                reason=reason,
                failed=True,
                error=error,
            )
    if fail_mode == "closed":
        return EnforcementResult(
            decision="deny",
            reason=str(error),
            failed=True,
            error=error,
        )
    return EnforcementResult(
        decision="allow",
        reason=None,
        failed=True,
        error=error,
    )


def _enforcement_from_result(
    result: EvaluateResult,
    envelope: Mapping[str, Any],
    *,
    fail_mode: str,
    on_ask: str,
) -> EnforcementResult:
    status = result.status
    try:
        expected_hash = action_hash_for_tool_call(envelope.get("toolCall"))
    except Exception:
        expected_hash = None
    if not result.action_hash or result.action_hash != expected_hash:
        return EnforcementResult(
            decision="deny",
            reason=_ACTION_MISMATCH_REASON,
            failed=True,
            status=status,
            result=result,
        )

    if status == "not_evaluated":
        failed = True
        if fail_mode == "closed":
            decision = "deny"
            reason = result.reason or _NOT_EVALUATED_REASON
        else:
            decision = result.decision
            reason = result.reason
    elif status in _FAILED_STATUSES:
        failed = True
        decision = result.decision
        failure_message = result.failure.message if result.failure is not None else None
        reason = result.reason or failure_message
    else:
        failed = False
        decision = result.decision
        reason = result.reason

    if decision == "ask" and on_ask != "return":
        decision = "deny"
        reason = result.reason or _CONFIRMATION_REASON

    return EnforcementResult(
        decision=decision,
        reason=reason,
        failed=failed,
        status=status,
        result=result,
    )


class Provon:
    """Synchronous client for the Provon Guardrail Evaluation API.

    Args:
        api_key: Project API key with the ``guard:invoke`` capability.
        base_url: API origin. Defaults to ``https://api.provon.dev``.
        timeout: Default request timeout in seconds. Defaults to 8 seconds.
        transport: Optional custom ``httpx`` transport (used by tests and
            advanced integrations).
        headers: Static headers sent with every request. They merge with the
            SDK defaults and per-call headers.
        fail_mode: How :meth:`enforce` and :meth:`enforce_tool_call` handle
            transport, timeout, and other non-authorization failures.
            ``"open"`` allows the action (default); ``"closed"`` denies it.
        record_decision: When true (default), guard requests send
            ``x-provon-record-decision: 1`` so the server records a decision
            span for every outcome.
        project_id: Optional default project id used by project-qualified
            helpers such as :meth:`memory_context`.
    """

    def __init__(
        self,
        api_key: str,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = 8.0,
        transport: Optional[httpx.BaseTransport] = None,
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
            {key: str(value) for key, value in headers.items()}
            if headers is not None
            else {}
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
        self._client = httpx.Client(
            base_url=self._base_url + "/",
            timeout=timeout,
            transport=transport,
            headers=default_headers,
        )

    @property
    def fail_mode(self) -> str:
        """Configured enforcement fail mode (``"open"`` or ``"closed"``)."""
        return self._fail_mode

    @property
    def project_id(self) -> Optional[str]:
        """Default project id used by project-qualified helpers."""
        return self._project_id

    def evaluate_tool_call(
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
        """Evaluate a tool call before it executes.

        The request is incremental: ``conversation_id`` identifies the stable
        conversation and ``delta`` contains only the new entries since the
        previous ``cursor``. The friendly ``delta`` form accepts
        ``{"role": "user"|"assistant", "content": "...", "id"?: "..."}``
        entries and is mapped to the server entry shape (user messages become
        ``source="root_user"``). Raw wire entries with ``kind`` in ``user``,
        ``assistant``, ``tool_call``, or ``tool_output`` are copied through
        unchanged. Cursor persistence is the caller's responsibility; pass the
        previous response's ``cursor`` back, or use :class:`GuardSession` to
        manage it automatically.

        ``mcp``, ``network``, ``files``, and ``arguments_truncated`` map to the
        conditional ``toolCall`` fields of the same names. ``runtime``,
        ``agent``, ``workspace``, and ``projectInstructions`` are sent as
        camelCase wire objects (for example ``sandboxMode``,
        ``delegationDepth``, ``gitBranch``).

        ``timeout``, ``headers``, ``trace_id``, and ``parent_span_id`` apply to
        this call only; trace ids map to ``x-otel-trace-id`` and
        ``x-otel-parent-span-id``.

        For full control over the envelope, use :meth:`evaluate`.
        """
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
        return self.evaluate(
            envelope,
            timeout=timeout,
            headers=headers,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
        )

    def evaluate(
        self,
        envelope: Dict[str, Any],
        *,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
    ) -> EvaluateResult:
        """Send a complete evaluation envelope and return the server response.

        This is for callers that already build the wire envelope (for example
        with ``tool_call``/``tool_output`` transcript entries or conditional
        ``mcp``/``network`` blocks). Per-call ``timeout``, ``headers``,
        ``trace_id``, and ``parent_span_id`` override the client defaults for
        this request only.
        """
        return self._post_guard(
            envelope,
            timeout=timeout,
            headers=headers,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
        )

    def enforce_tool_call(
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
        """Evaluate a tool call and apply fail-mode and confirmation policy.

        Accepts the same parameters as :meth:`evaluate_tool_call`. The returned
        :class:`EnforcementResult` carries the final decision a host should act
        on; transport and API failures never raise through this method. When
        the server asks for confirmation, ``on_ask="return"`` keeps ``ask``
        while the default ``"deny"`` downgrades it to a denial.
        """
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
        return self.enforce(
            envelope,
            on_ask=on_ask,
            timeout=timeout,
            headers=headers,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
        )

    def enforce(
        self,
        envelope: Dict[str, Any],
        *,
        on_ask: str = "deny",
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
    ) -> EnforcementResult:
        """Send a raw envelope and return a fail-mode-aware decision.

        Applies the agent-hook enforcement semantics: action-hash verification,
        fail mode for transport/API/invalid-response failures, server failure
        policy for failed statuses, fail-closed handling for ``401``/``403``/
        ``413``, one cursor-rejection retry, and ask policy. This method does
        not persist session state; use :class:`GuardSession` for incremental
        cursor and delivery tracking.
        """
        request_envelope = dict(envelope)
        request_options: Dict[str, Any] = {
            "timeout": timeout,
            "headers": headers,
            "trace_id": trace_id,
            "parent_span_id": parent_span_id,
        }
        try:
            try:
                result = self._post_guard(request_envelope, **request_options)
            except ProvonAPIError as exc:
                if request_envelope.get("cursor") and _is_cursor_rejection(exc):
                    request_envelope.pop("cursor", None)
                    result = self._post_guard(request_envelope, **request_options)
                else:
                    raise
        except Exception as exc:
            return _enforcement_from_error(exc, fail_mode=self._fail_mode)
        return _enforcement_from_result(
            result,
            request_envelope,
            fail_mode=self._fail_mode,
            on_ask=on_ask,
        )

    def memory_context(
        self,
        *,
        layer: str = "recall",
        query: Optional[str] = None,
        limit: Optional[int] = None,
        project_id: Optional[str] = None,
        timeout: float = _MEMORY_CONTEXT_TIMEOUT,
        headers: Optional[Mapping[str, str]] = None,
    ) -> Optional[MemoryContext]:
        """Fetch bounded project memory context for injection.

        Mirrors the agent-hook ``GET /v1/projects/:projectId/memories/context``
        call: ``baseline`` for session start and ``recall`` (default, with a
        default limit of 8) for per-prompt retrieval. The helper is
        best-effort: it returns ``None`` when the project id is unavailable or
        the request fails, and never raises for transport or API errors.
        """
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
            {
                "Authorization": f"Bearer {self._api_key}",
                "Accept": "application/json",
            }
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
            response = self._client.send(request)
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

    def _post_guard(
        self,
        envelope: Mapping[str, Any],
        *,
        timeout: Optional[float],
        headers: Optional[Mapping[str, str]],
        trace_id: Optional[str],
        parent_span_id: Optional[str],
    ) -> EvaluateResult:
        request_headers = self._request_headers(
            headers=headers,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
        )
        effective_timeout = self._timeout if timeout is None else timeout
        request_options: Dict[str, Any] = {
            "json": envelope,
            "headers": request_headers,
        }
        if timeout is not None:
            request_options["timeout"] = timeout
        try:
            response = self._client.post(GUARD_PATH, **request_options)
        except httpx.TimeoutException as exc:
            raise ProvonTimeout(
                f"Provon request timed out after {effective_timeout} seconds."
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

    def close(self) -> None:
        """Close the underlying HTTP client and release its resources."""
        self._client.close()

    def __enter__(self) -> "Provon":
        return self

    def __exit__(self, exc_type: Any, exc: Any, traceback: Any) -> None:
        self.close()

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
