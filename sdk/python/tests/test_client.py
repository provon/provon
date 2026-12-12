"""Tests for the Provon Python SDK.

All HTTP traffic is handled by ``httpx.MockTransport``; these tests never
touch the network.
"""

import json
from typing import Any, Dict, List

import httpx
import pytest

from provon import (
    Assessment,
    EvaluateResult,
    Failure,
    Location,
    Provon,
    ProvonAPIError,
    ProvonError,
    ProvonNetworkError,
    ProvonTimeout,
    Rule,
    __version__,
)

API_KEY = "pvk_test_secret_key"
BASE_URL = "https://api.provon.dev"
EVALUATE_URL = "https://api.provon.dev/v1/guardrails/evaluate"

SAMPLE_RESPONSE: Dict[str, Any] = {
    "review_id": "rev_01J9Z8Y6R7Q3M2V5",
    "status": "completed",
    "decision": "ask",
    "mode": "enforce",
    "call_id": "call_2",
    "action_hash": "sha256:9f2c4e0000000000000000000000000000000000000000000000000000000000",
    "matched": True,
    "would_block": False,
    "would_ask": True,
    "decision_source": "model",
    "assessment": {
        "outcome": "deny",
        "risk_level": "medium",
        "user_authorization": "low",
        "p_deny": 62,
        "rationale": "The command removes a directory without confirming contents.",
    },
    "rule": {
        "plugin_id": "provon.guard.action-authorization",
        "policy_id": "default",
        "action": "block",
        "direction": "output",
    },
    "reason": "Action authorization requires confirmation.",
    "failure": None,
    "duration_ms": 842,
}


class RecordingTransport:
    """Build a Provon client backed by a handler that records requests."""

    def __init__(self, handler: Any) -> None:
        self.handler = handler
        self.requests: List[httpx.Request] = []

        def recording_handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return handler(request)

        self.transport = httpx.MockTransport(recording_handler)

    def client(self, **kwargs: Any) -> Provon:
        options: Dict[str, Any] = {
            "api_key": API_KEY,
            "base_url": BASE_URL,
            "timeout": 8.0,
            "transport": self.transport,
        }
        options.update(kwargs)
        return Provon(**options)

    def last_body(self) -> Dict[str, Any]:
        return json.loads(self.requests[-1].content.decode("utf-8"))


def json_response(payload: Any, status_code: int = 200) -> httpx.Response:
    return httpx.Response(status_code, json=payload)


# ---------------------------------------------------------------------------
# Request construction
# ---------------------------------------------------------------------------


def test_version_and_public_exports() -> None:
    assert __version__ == "0.1.0"
    assert issubclass(ProvonAPIError, ProvonError)
    assert issubclass(ProvonTimeout, ProvonError)
    assert issubclass(ProvonNetworkError, ProvonError)


def test_evaluate_tool_call_sends_url_bearer_and_stage() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    result = client.evaluate_tool_call(
        name="bash",
        kind="shell",
        arguments={"command": "npm test"},
    )

    request = recorder.requests[0]
    assert request.method == "POST"
    assert str(request.url) == EVALUATE_URL
    assert request.headers["Authorization"] == f"Bearer {API_KEY}"
    assert request.headers["Content-Type"] == "application/json"
    assert request.headers["Accept"] == "application/json"

    body = recorder.last_body()
    assert body["stage"] == "pre_tool_use"
    assert body["pending_tool_call"] == {
        "kind": "shell",
        "name": "bash",
        "arguments": {"command": "npm test"},
    }
    assert "conversation" not in body
    assert "source" not in body
    assert "session_id" not in body

    assert isinstance(result, EvaluateResult)


def test_kind_defaults_to_native_tool() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    client.evaluate_tool_call(name="some_host_tool")

    assert recorder.last_body()["pending_tool_call"]["kind"] == "native_tool"


def test_optional_pending_fields_are_included_when_provided() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    client.evaluate_tool_call(
        name="Bash",
        kind="shell",
        arguments={"command": "rm -rf build"},
        call_id="call_9",
        cwd="/repo",
        justification="Clean the build directory.",
        session_id="session_123",
        source="claude",
    )

    body = recorder.last_body()
    assert body["source"] == "claude"
    assert body["session_id"] == "session_123"
    assert body["pending_tool_call"] == {
        "kind": "shell",
        "name": "Bash",
        "arguments": {"command": "rm -rf build"},
        "call_id": "call_9",
        "cwd": "/repo",
        "justification": "Clean the build directory.",
    }


def test_friendly_transcript_is_mapped_to_wire_shape() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    client.evaluate_tool_call(
        name="bash",
        transcript=[
            {"role": "user", "content": "Run the test suite"},
            {"role": "assistant", "content": "Running it now."},
        ],
    )

    assert recorder.last_body()["conversation"] == {
        "transcript": [
            {"kind": "user", "source": "root_user", "text": "Run the test suite"},
            {"kind": "assistant", "text": "Running it now."},
        ]
    }


def test_transcript_accepts_text_key_as_content_alias() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    client.evaluate_tool_call(
        name="bash",
        transcript=[{"role": "user", "text": "hello"}],
    )

    entry = recorder.last_body()["conversation"]["transcript"][0]
    assert entry == {"kind": "user", "source": "root_user", "text": "hello"}


def test_unknown_transcript_role_raises_provon_error() -> None:
    client = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE)).client()

    with pytest.raises(ProvonError):
        client.evaluate_tool_call(
            name="bash",
            transcript=[{"role": "system", "content": "you are helpful"}],
        )


def test_optional_evidence_sections_pass_through() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    runtime = {"sandbox_mode": "workspace-write", "network": "restricted"}
    agent = {"origin": "main", "delegation_depth": 0}
    workspace = {"cwd": "/repo", "git_branch": "feat/x"}
    instructions = [{"path": "/repo/AGENTS.md", "text": "Do not touch migrations."}]

    client.evaluate_tool_call(
        name="write_file",
        kind="file_write",
        runtime=runtime,
        agent=agent,
        workspace=workspace,
        project_instructions=instructions,
    )

    body = recorder.last_body()
    assert body["runtime"] == runtime
    assert body["agent"] == agent
    assert body["workspace"] == workspace
    assert body["project_instructions"] == instructions


def test_base_url_trailing_slash_is_normalized() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client(base_url="https://example.test/")

    client.evaluate_tool_call(name="bash")

    assert str(recorder.requests[0].url) == "https://example.test/v1/guardrails/evaluate"


def test_evaluate_raw_envelope_is_sent_unchanged() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    envelope = {
        "stage": "pre_tool_use",
        "source": "cursor",
        "pending_tool_call": {
            "kind": "network",
            "name": "curl",
            "network": {"host": "example.com", "protocol": "https"},
        },
        "conversation": {
            "transcript": [
                {
                    "kind": "tool_call",
                    "call_id": "c1",
                    "name": "Bash",
                    "arguments": {"command": "ls"},
                }
            ]
        },
    }

    result = client.evaluate(envelope)

    assert recorder.last_body() == envelope
    assert result.decision == "ask"


def test_empty_api_key_is_rejected() -> None:
    with pytest.raises(ProvonError):
        Provon(api_key="")


# ---------------------------------------------------------------------------
# Response parsing
# ---------------------------------------------------------------------------


def test_response_is_projected_into_dataclasses() -> None:
    client = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE)).client()

    result = client.evaluate_tool_call(name="bash")

    assert result.review_id == "rev_01J9Z8Y6R7Q3M2V5"
    assert result.status == "completed"
    assert result.decision == "ask"
    assert result.mode == "enforce"
    assert result.call_id == "call_2"
    assert result.action_hash.startswith("sha256:")
    assert result.matched is True
    assert result.would_block is False
    assert result.would_ask is True
    assert result.decision_source == "model"
    assert result.reason == "Action authorization requires confirmation."
    assert result.duration_ms == 842
    assert result.not_evaluated_reason is None
    assert result.failure is None

    assert isinstance(result.assessment, Assessment)
    assert result.assessment.outcome == "deny"
    assert result.assessment.risk_level == "medium"
    assert result.assessment.user_authorization == "low"
    assert result.assessment.p_deny == 62
    assert result.assessment.rationale.startswith("The command removes")

    assert result.rule is not None
    assert result.rule.plugin_id == "provon.guard.action-authorization"
    assert result.rule.policy_id == "default"
    assert result.rule.action == "block"
    assert result.rule.direction == "output"

    # The raw payload is retained for forward compatibility.
    assert result.raw["review_id"] == result.review_id

    assert result.allowed is False
    assert result.denied is False
    assert result.requires_confirmation is True


def test_allow_decision_helpers() -> None:
    payload = dict(SAMPLE_RESPONSE, decision="allow", would_block=False, would_ask=False)
    result = RecordingTransport(lambda request: json_response(payload)).client().evaluate(
        {"stage": "pre_tool_use", "pending_tool_call": {"kind": "shell", "name": "x"}}
    )
    assert result.allowed is True
    assert result.denied is False
    assert result.requires_confirmation is False


def test_failure_and_not_evaluated_are_parsed() -> None:
    payload = {
        "review_id": "rev_1",
        "status": "not_evaluated",
        "decision": "ask",
        "decision_source": "none",
        "matched": False,
        "would_block": False,
        "would_ask": True,
        "assessment": None,
        "rule": None,
        "reason": "No root user instruction.",
        "failure": None,
        "duration_ms": 12,
        "not_evaluated_reason": "missing_root_instruction",
    }
    result = RecordingTransport(lambda request: json_response(payload)).client().evaluate(
        {"stage": "pre_tool_use", "pending_tool_call": {"kind": "shell", "name": "x"}}
    )
    assert result.status == "not_evaluated"
    assert result.not_evaluated_reason == "missing_root_instruction"
    assert result.decision_source == "none"
    assert result.assessment is None

    failed_payload = {
        **payload,
        "status": "failed",
        "decision": "ask",
        "failure": {"kind": "unavailable", "retryable": True, "message": "model down"},
    }
    failed = RecordingTransport(
        lambda request: json_response(failed_payload)
    ).client().evaluate(
        {"stage": "pre_tool_use", "pending_tool_call": {"kind": "shell", "name": "x"}}
    )
    assert failed.failure is not None
    assert failed.failure.kind == "unavailable"
    assert failed.failure.retryable is True
    assert failed.failure.message == "model down"


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


def test_nested_error_body_raises_api_error_with_code_and_field() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={
                "error": {
                    "code": "INVALID_REQUEST",
                    "message": "invalid kind",
                    "details": {"field": "pending_tool_call.kind"},
                }
            },
        )

    client = RecordingTransport(handler).client()
    with pytest.raises(ProvonAPIError) as exc_info:
        client.evaluate_tool_call(name="bash", kind="bogus")

    error = exc_info.value
    assert isinstance(error, ProvonError)
    assert error.status_code == 400
    assert error.code == "INVALID_REQUEST"
    assert error.field == "pending_tool_call.kind"
    assert "invalid kind" in str(error)


def test_flat_error_body_raises_api_error_with_code() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401, json={"code": "UNAUTHORIZED", "message": "missing or invalid key"}
        )

    client = RecordingTransport(handler).client()
    with pytest.raises(ProvonAPIError) as exc_info:
        client.evaluate_tool_call(name="bash")

    assert exc_info.value.status_code == 401
    assert exc_info.value.code == "UNAUTHORIZED"
    assert "invalid key" in str(exc_info.value)


def test_5xx_with_non_json_body_uses_fallback_message() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="Service Unavailable")

    client = RecordingTransport(handler).client()
    with pytest.raises(ProvonAPIError) as exc_info:
        client.evaluate_tool_call(name="bash")

    assert exc_info.value.status_code == 503
    assert exc_info.value.code is None
    assert "503" in str(exc_info.value)


def test_timeout_is_wrapped_as_provon_timeout() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out")

    client = RecordingTransport(handler).client(timeout=0.01)
    with pytest.raises(ProvonTimeout):
        client.evaluate_tool_call(name="bash")


def test_network_error_is_wrapped_as_provon_network_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    client = RecordingTransport(handler).client()
    with pytest.raises(ProvonNetworkError):
        client.evaluate_tool_call(name="bash")


def test_context_manager_closes_client() -> None:
    transport = httpx.MockTransport(lambda request: json_response(SAMPLE_RESPONSE))
    with Provon(api_key=API_KEY, transport=transport) as client:
        result = client.evaluate_tool_call(name="bash")
        assert result.decision == "ask"


def test_rule_location_is_projected_as_location_object() -> None:
    payload = dict(SAMPLE_RESPONSE)
    payload["rule"] = dict(
        SAMPLE_RESPONSE["rule"],
        location={"path": "src/agent.py", "start": 12, "end": 18},
    )
    result = EvaluateResult.from_wire(payload)

    assert isinstance(result.rule, Rule)
    assert isinstance(result.rule.location, Location)
    assert result.rule.location.path == "src/agent.py"
    assert result.rule.location.start == 12
    assert result.rule.location.end == 18
    # The raw wire payload stays available for forward compatibility.
    assert result.rule.location.raw["path"] == "src/agent.py"


def test_rule_location_defaults_to_none_when_absent() -> None:
    result = EvaluateResult.from_wire(SAMPLE_RESPONSE)
    assert result.rule is not None
    assert result.rule.location is None
