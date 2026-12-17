"""Synchronous HTTP client for the Provon guardrail evaluation API."""

from typing import Any, Dict, List, Mapping, Optional, Sequence

import httpx

from ._version import __version__
from .errors import (
    ProvonAPIError,
    ProvonError,
    ProvonNetworkError,
    ProvonTimeout,
    parse_error_body,
)
from .models import EvaluateResult

DEFAULT_BASE_URL = "https://api.provon.dev"
EVALUATE_PATH = "/v1/eval"

# Friendly delta roles accepted by :meth:`Provon.evaluate_tool_call`.
_VALID_ROLES = ("user", "assistant")


def _friendly_delta_entry(message: Mapping[str, Any]) -> Dict[str, Any]:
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
    arguments: Optional[Dict[str, Any]],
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

    envelope: Dict[str, Any] = {
        "stage": "tool_call_pre",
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


class Provon:
    """Synchronous client for the Provon Guardrail Evaluation API.

    Args:
        api_key: Project API key with the ``evaluations:invoke`` capability.
        base_url: API origin. Defaults to ``https://api.provon.dev``.
        timeout: Request timeout in seconds. Defaults to 8 seconds.
        transport: Optional custom ``httpx`` transport (used by tests and
            advanced integrations).
    """

    def __init__(
        self,
        api_key: str,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = 8.0,
        transport: Optional[httpx.BaseTransport] = None,
    ) -> None:
        if not api_key or not isinstance(api_key, str):
            raise ProvonError("api_key is required.")
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._client = httpx.Client(
            base_url=self._base_url + "/",
            timeout=timeout,
            transport=transport,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": f"provon-python/{__version__}",
            },
        )

    def evaluate_tool_call(
        self,
        name: str,
        conversation_id: str,
        kind: str = "native_tool",
        arguments: Optional[Dict[str, Any]] = None,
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
    ) -> EvaluateResult:
        """Evaluate a tool call before it executes.

        The request is incremental: ``conversation_id`` identifies the stable
        conversation and ``delta`` contains only the new entries since the
        previous ``cursor``. The friendly ``delta`` form accepts
        ``{"role": "user"|"assistant", "content": "...", "id"?: "..."}``
        entries and is mapped to the server entry shape (user messages become
        ``source="root_user"``). Cursor persistence is the caller's
        responsibility; pass the previous response's ``cursor`` back.

        For full control over the evidence envelope, use :meth:`evaluate`.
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
        )
        return self.evaluate(envelope)

    def evaluate(self, envelope: Dict[str, Any]) -> EvaluateResult:
        """Send a complete, raw evaluation envelope and return the decision.

        This is the escape hatch for callers that already build the wire
        envelope (for example with ``tool_call``/``tool_output`` transcript
        entries or conditional ``mcp``/``network`` blocks).
        """
        try:
            response = self._client.post(EVALUATE_PATH, json=envelope)
        except httpx.TimeoutException as exc:
            raise ProvonTimeout(f"Provon request timed out after {self._timeout} seconds.") from exc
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
