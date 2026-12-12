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
EVALUATE_PATH = "/v1/guardrails/evaluate"

# Friendly transcript roles accepted by :meth:`Provon.evaluate_tool_call`.
_VALID_ROLES = ("user", "assistant")


def _friendly_transcript_entry(message: Mapping[str, Any]) -> Dict[str, Any]:
    role = message.get("role")
    text = message.get("content", message.get("text", ""))
    if role == "user":
        # Only direct human input is authoritative. The friendly helper
        # attributes it to the root user by default.
        return {"kind": "user", "source": "root_user", "text": text}
    if role == "assistant":
        return {"kind": "assistant", "text": text}
    raise ProvonError(
        "Unsupported transcript role "
        f"{role!r}; expected one of: {', '.join(_VALID_ROLES)}."
    )


def _build_envelope(
    *,
    name: str,
    kind: str,
    arguments: Optional[Dict[str, Any]],
    call_id: Optional[str],
    cwd: Optional[str],
    justification: Optional[str],
    session_id: Optional[str],
    source: Optional[str],
    transcript: Optional[Sequence[Mapping[str, Any]]],
    runtime: Optional[Dict[str, Any]],
    agent: Optional[Dict[str, Any]],
    workspace: Optional[Dict[str, Any]],
    project_instructions: Optional[List[Dict[str, Any]]],
) -> Dict[str, Any]:
    pending_tool_call: Dict[str, Any] = {"kind": kind, "name": name}
    if call_id is not None:
        pending_tool_call["call_id"] = call_id
    if arguments is not None:
        pending_tool_call["arguments"] = arguments
    if cwd is not None:
        pending_tool_call["cwd"] = cwd
    if justification is not None:
        pending_tool_call["justification"] = justification

    envelope: Dict[str, Any] = {
        "stage": "pre_tool_use",
        "pending_tool_call": pending_tool_call,
    }
    if source is not None:
        envelope["source"] = source
    if session_id is not None:
        envelope["session_id"] = session_id
    if transcript is not None:
        envelope["conversation"] = {
            "transcript": [_friendly_transcript_entry(message) for message in transcript]
        }
    if runtime is not None:
        envelope["runtime"] = runtime
    if agent is not None:
        envelope["agent"] = agent
    if workspace is not None:
        envelope["workspace"] = workspace
    if project_instructions is not None:
        envelope["project_instructions"] = project_instructions
    return envelope


class Provon:
    """Synchronous client for the Provon Guardrail Evaluation API.

    Args:
        api_key: Project API key with the ``guardrails:evaluate`` capability.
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
        kind: str = "native_tool",
        arguments: Optional[Dict[str, Any]] = None,
        call_id: Optional[str] = None,
        cwd: Optional[str] = None,
        justification: Optional[str] = None,
        session_id: Optional[str] = None,
        source: Optional[str] = None,
        transcript: Optional[Sequence[Mapping[str, Any]]] = None,
        runtime: Optional[Dict[str, Any]] = None,
        agent: Optional[Dict[str, Any]] = None,
        workspace: Optional[Dict[str, Any]] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
    ) -> EvaluateResult:
        """Evaluate a tool call before it executes.

        The friendly ``transcript`` form accepts ``{"role": "user"|"assistant",
        "content": "..."}`` entries and is mapped to the server transcript
        shape (user messages become ``source="root_user"``).

        For full control over the evidence envelope, use :meth:`evaluate`.
        """
        envelope = _build_envelope(
            name=name,
            kind=kind,
            arguments=arguments,
            call_id=call_id,
            cwd=cwd,
            justification=justification,
            session_id=session_id,
            source=source,
            transcript=transcript,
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
