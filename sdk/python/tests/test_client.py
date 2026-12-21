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
    EnforcementResult,
    EvaluateResult,
    Failure,
    GuardSession,
    GuardSessionState,
    GuardSessionStore,
    InMemoryGuardSessionStore,
    Location,
    MemoryContext,
    Provon,
    ProvonAPIError,
    ProvonError,
    ProvonNetworkError,
    ProvonTimeout,
    Rule,
    __version__,
    action_hash,
)

API_KEY = "pvk_test_secret_key"
BASE_URL = "https://api.provon.dev"
GUARD_URL = "https://api.provon.dev/v1/guard"

SAMPLE_RESPONSE: Dict[str, Any] = {
    "evaluationId": "rev_01J9Z8Y6R7Q3M2V5",
    "status": "completed",
    "cursor": "cur_sample_1",
    "decision": "ask",
    "mode": "enforce",
    "callId": "call_2",
    "actionHash": "sha256:9f2c4e0000000000000000000000000000000000000000000000000000000000",
    "matched": True,
    "wouldBlock": False,
    "wouldAsk": True,
    "decisionSource": "model",
    "assessment": {
        "outcome": "deny",
        "riskLevel": "medium",
        "userAuthorization": "low",
        "pDeny": 62,
        "rationale": "The command removes a directory without confirming contents.",
    },
    "rule": {
        "pluginId": "provon.guard.action-authorization",
        "policyId": "default",
        "action": "block",
        "direction": "output",
    },
    "reason": "Action authorization requires confirmation.",
    "failure": None,
    "durationMs": 842,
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
    assert callable(action_hash)
    assert EnforcementResult(decision="allow").allowed is True
    assert MemoryContext().context is None
    assert GuardSessionState().cursor is None
    assert InMemoryGuardSessionStore is not None
    assert GuardSessionStore is not None
    assert GuardSession is not None


def test_evaluate_tool_call_sends_url_bearer_and_envelope() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    result = client.evaluate_tool_call(
        name="bash",
        conversation_id="conv_1",
        kind="shell",
        arguments={"command": "npm test"},
    )

    request = recorder.requests[0]
    assert request.method == "POST"
    assert str(request.url) == GUARD_URL
    assert request.headers["Authorization"] == f"Bearer {API_KEY}"
    assert request.headers["Content-Type"] == "application/json"
    assert request.headers["Accept"] == "application/json"

    body = recorder.last_body()
    assert "stage" not in body
    assert body["conversationId"] == "conv_1"
    assert body["toolCall"] == {
        "kind": "shell",
        "name": "bash",
        "arguments": {"command": "npm test"},
    }
    assert "conversation" not in body
    assert "sessionId" not in body
    assert "source" not in body

    assert isinstance(result, EvaluateResult)
    assert result.cursor == "cur_sample_1"


def test_kind_defaults_to_native_tool() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    client.evaluate_tool_call(name="some_host_tool", conversation_id="conv_1")

    assert recorder.last_body()["toolCall"]["kind"] == "native_tool"


def test_optional_pending_fields_are_included_when_provided() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    client.evaluate_tool_call(
        name="Bash",
        conversation_id="conv_123",
        cursor="cur_prev",
        kind="shell",
        arguments={"command": "rm -rf build"},
        call_id="call_9",
        cwd="/repo",
        justification="Clean the build directory.",
        source="claude",
    )

    body = recorder.last_body()
    assert body["conversationId"] == "conv_123"
    assert body["cursor"] == "cur_prev"
    assert body["source"] == "claude"
    assert "sessionId" not in body
    assert body["toolCall"] == {
        "kind": "shell",
        "name": "Bash",
        "arguments": {"command": "rm -rf build"},
        "callId": "call_9",
        "cwd": "/repo",
        "justification": "Clean the build directory.",
    }


def test_delta_is_mapped_to_wire_shape_at_top_level() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    client.evaluate_tool_call(
        name="bash",
        conversation_id="conv_1",
        delta=[
            {"id": "msg_1", "role": "user", "content": "Run the test suite"},
            {"id": "msg_2", "role": "assistant", "content": "Running it now."},
        ],
    )

    body = recorder.last_body()
    assert body["delta"] == [
        {"id": "msg_1", "kind": "user", "source": "root_user", "text": "Run the test suite"},
        {"id": "msg_2", "kind": "assistant", "text": "Running it now."},
    ]
    assert "conversation" not in body


def test_delta_accepts_text_key_as_content_alias() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    client.evaluate_tool_call(
        name="bash",
        conversation_id="conv_1",
        delta=[{"role": "user", "text": "hello"}],
    )

    entry = recorder.last_body()["delta"][0]
    assert entry == {"kind": "user", "source": "root_user", "text": "hello"}


def test_unknown_delta_role_raises_provon_error() -> None:
    client = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE)).client()

    with pytest.raises(ProvonError):
        client.evaluate_tool_call(
            name="bash",
            conversation_id="conv_1",
            delta=[{"role": "system", "content": "you are helpful"}],
        )


def test_incremental_compaction_fields_pass_through_at_top_level() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    client.evaluate_tool_call(
        name="bash",
        conversation_id="conv_1",
        cursor="cur_1",
        retained_user_instructions=["Do not touch migrations."],
        is_compacted=True,
    )

    body = recorder.last_body()
    assert body["cursor"] == "cur_1"
    assert body["retainedUserInstructions"] == ["Do not touch migrations."]
    assert body["isCompacted"] is True
    assert "conversation" not in body


def test_optional_evidence_sections_pass_through() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    runtime = {"sandboxMode": "workspace-write", "network": "restricted"}
    agent = {"origin": "main", "delegationDepth": 0}
    workspace = {"cwd": "/repo", "gitBranch": "feat/x"}
    instructions = [{"path": "/repo/AGENTS.md", "text": "Do not touch migrations."}]

    client.evaluate_tool_call(
        name="write_file",
        conversation_id="conv_1",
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
    assert body["projectInstructions"] == instructions


def test_base_url_trailing_slash_is_normalized() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client(base_url="https://example.test/")

    client.evaluate_tool_call(name="bash", conversation_id="conv_1")

    assert str(recorder.requests[0].url) == "https://example.test/v1/guard"


def test_evaluate_raw_envelope_is_sent_unchanged() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    envelope = {
        "conversationId": "conv_1",
        "cursor": "cur_prev",
        "source": "cursor",
        "toolCall": {
            "kind": "network",
            "name": "curl",
            "network": {"host": "example.com", "protocol": "https"},
        },
        "delta": [
            {
                "id": "entry_1",
                "kind": "tool_call",
                "callId": "c1",
                "name": "Bash",
                "arguments": {"command": "ls"},
            }
        ],
    }

    result = client.evaluate(envelope)

    assert recorder.last_body() == envelope
    assert result.decision == "ask"


def test_empty_api_key_is_rejected() -> None:
    with pytest.raises(ProvonError):
        Provon(api_key="")


def test_invalid_fail_mode_is_rejected() -> None:
    transport = httpx.MockTransport(lambda request: json_response(SAMPLE_RESPONSE))
    with pytest.raises(ProvonError):
        Provon(api_key=API_KEY, transport=transport, fail_mode="audit")


def test_conditional_tool_call_fields_are_mapped() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    client.evaluate_tool_call(
        name="mcp__github__search",
        conversation_id="conv_1",
        kind="mcp",
        arguments={"query": "repo:provon"},
        mcp={"server": "github", "tool": "search", "connector": "github"},
        arguments_truncated=False,
    )
    assert recorder.last_body()["toolCall"] == {
        "kind": "mcp",
        "name": "mcp__github__search",
        "arguments": {"query": "repo:provon"},
        "mcp": {"server": "github", "tool": "search", "connector": "github"},
        "argumentsTruncated": False,
    }

    client.evaluate_tool_call(
        name="fetch_url",
        conversation_id="conv_1",
        kind="network",
        arguments={"url": "https://example.com"},
        network={"host": "example.com", "protocol": "https", "port": 443, "triggerCallId": "c1"},
    )
    assert recorder.last_body()["toolCall"] == {
        "kind": "network",
        "name": "fetch_url",
        "arguments": {"url": "https://example.com"},
        "network": {"host": "example.com", "protocol": "https", "port": 443, "triggerCallId": "c1"},
    }

    client.evaluate_tool_call(
        name="Write",
        conversation_id="conv_1",
        kind="file_write",
        arguments={"path": "/repo/a.py"},
        files=["/repo/a.py", "/repo/b.py"],
        arguments_truncated=True,
    )
    assert recorder.last_body()["toolCall"] == {
        "kind": "file_write",
        "name": "Write",
        "arguments": {"path": "/repo/a.py"},
        "files": ["/repo/a.py", "/repo/b.py"],
        "argumentsTruncated": True,
    }


def test_arguments_accept_any_json_value() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()

    for value in (["a", 1], "echo hi", 42, False):
        client.evaluate_tool_call(
            name="native",
            conversation_id="conv_1",
            arguments=value,
        )
        assert recorder.last_body()["toolCall"]["arguments"] == value


def test_raw_wire_delta_entries_pass_through() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client()
    raw = {
        "id": "entry_1",
        "kind": "tool_call",
        "callId": "c1",
        "name": "Bash",
        "arguments": {"command": "ls"},
    }

    client.evaluate_tool_call(
        name="bash",
        conversation_id="conv_1",
        delta=[raw, {"id": "msg_1", "role": "user", "content": "List files."}],
    )

    assert recorder.last_body()["delta"] == [
        raw,
        {"id": "msg_1", "kind": "user", "source": "root_user", "text": "List files."},
    ]


def test_headers_trace_and_record_decision_defaults() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client(headers={"x-static": "base", "x-override": "base"})

    client.evaluate_tool_call(name="bash", conversation_id="conv_1", timeout=2.5)

    request = recorder.requests[0]
    assert request.headers["x-static"] == "base"
    assert request.headers["x-override"] == "base"
    assert request.headers["x-provon-record-decision"] == "1"
    assert "x-otel-trace-id" not in request.headers
    assert "x-otel-parent-span-id" not in request.headers
    assert request.extensions["timeout"]["read"] == 2.5


def test_record_decision_can_be_disabled() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client(record_decision=False)

    client.evaluate_tool_call(name="bash", conversation_id="conv_1")

    assert "x-provon-record-decision" not in recorder.requests[0].headers


def test_per_call_headers_and_trace_headers_merge() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client(headers={"x-static": "base", "x-override": "base"})

    client.evaluate_tool_call(
        name="bash",
        conversation_id="conv_1",
        headers={"x-override": "call", "x-call": "yes"},
        trace_id="a" * 32,
        parent_span_id="b" * 16,
    )

    request = recorder.requests[0]
    assert request.headers["authorization"] == f"Bearer {API_KEY}"
    assert request.headers["x-static"] == "base"
    assert request.headers["x-override"] == "call"
    assert request.headers["x-call"] == "yes"
    assert request.headers["x-otel-trace-id"] == "a" * 32
    assert request.headers["x-otel-parent-span-id"] == "b" * 16
    assert request.headers["x-provon-record-decision"] == "1"


def test_evaluate_raw_accepts_per_call_options() -> None:
    recorder = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE))
    client = recorder.client(headers={"x-override": "base"})

    envelope = {"conversationId": "conv_1", "toolCall": {"kind": "shell", "name": "bash"}}
    client.evaluate(
        envelope,
        timeout=1.25,
        headers={"x-override": "call", "x-extra": "1"},
        trace_id="c" * 32,
        parent_span_id="d" * 16,
    )

    request = recorder.requests[0]
    assert request.headers["x-override"] == "call"
    assert request.headers["x-extra"] == "1"
    assert request.headers["x-otel-trace-id"] == "c" * 32
    assert request.headers["x-otel-parent-span-id"] == "d" * 16
    assert request.extensions["timeout"]["read"] == 1.25
    assert recorder.last_body() == envelope


def test_per_call_timeout_is_used_for_timeout_error_message() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    client = RecordingTransport(handler).client(timeout=8.0)
    with pytest.raises(ProvonTimeout) as exc_info:
        client.evaluate_tool_call(name="bash", conversation_id="conv_1", timeout=0.25)
    assert "0.25" in str(exc_info.value)


def test_allowed_requires_completed_status() -> None:
    allow_payload = dict(SAMPLE_RESPONSE, decision="allow", status="completed")
    assert EvaluateResult.from_wire(allow_payload).allowed is True
    for status in ("not_evaluated", "failed", "timed_out", "aborted", None):
        result = EvaluateResult.from_wire(dict(SAMPLE_RESPONSE, decision="allow", status=status))
        assert result.allowed is False
    not_evaluated = EvaluateResult.from_wire(
        dict(SAMPLE_RESPONSE, decision="deny", status="not_evaluated")
    )
    assert not_evaluated.allowed is False
    assert not_evaluated.denied is True
    assert not_evaluated.requires_confirmation is False


# ---------------------------------------------------------------------------
# Response parsing
# ---------------------------------------------------------------------------


def test_response_is_projected_into_dataclasses() -> None:
    client = RecordingTransport(lambda request: json_response(SAMPLE_RESPONSE)).client()

    result = client.evaluate_tool_call(name="bash", conversation_id="conv_1")

    assert result.review_id == "rev_01J9Z8Y6R7Q3M2V5"
    assert result.status == "completed"
    assert result.cursor == "cur_sample_1"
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
    assert result.raw["evaluationId"] == result.review_id

    assert result.allowed is False
    assert result.denied is False
    assert result.requires_confirmation is True


def test_cursor_is_projected_including_null() -> None:
    assert EvaluateResult.from_wire({**SAMPLE_RESPONSE, "cursor": "cur_next"}).cursor == "cur_next"
    assert EvaluateResult.from_wire({**SAMPLE_RESPONSE, "cursor": None}).cursor is None
    without_cursor = {k: v for k, v in SAMPLE_RESPONSE.items() if k != "cursor"}
    assert EvaluateResult.from_wire(without_cursor).cursor is None


def test_allow_decision_helpers() -> None:
    payload = dict(SAMPLE_RESPONSE, decision="allow", wouldBlock=False, wouldAsk=False)
    result = RecordingTransport(lambda request: json_response(payload)).client().evaluate(
        {"toolCall": {"kind": "shell", "name": "x"}}
    )
    assert result.allowed is True
    assert result.denied is False
    assert result.requires_confirmation is False


def test_failure_and_not_evaluated_are_parsed() -> None:
    payload = {
        "evaluationId": "rev_1",
        "status": "not_evaluated",
        "decision": "ask",
        "decisionSource": "none",
        "matched": False,
        "wouldBlock": False,
        "wouldAsk": True,
        "assessment": None,
        "rule": None,
        "reason": "No root user instruction.",
        "failure": None,
        "durationMs": 12,
        "notEvaluatedReason": "missing_root_instruction",
    }
    result = RecordingTransport(lambda request: json_response(payload)).client().evaluate(
        {"toolCall": {"kind": "shell", "name": "x"}}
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
        {"toolCall": {"kind": "shell", "name": "x"}}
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
                    "details": {"field": "toolCall.kind"},
                }
            },
        )

    client = RecordingTransport(handler).client()
    with pytest.raises(ProvonAPIError) as exc_info:
        client.evaluate_tool_call(name="bash", conversation_id="conv_1", kind="bogus")

    error = exc_info.value
    assert isinstance(error, ProvonError)
    assert error.status_code == 400
    assert error.code == "INVALID_REQUEST"
    assert error.field == "toolCall.kind"
    assert "invalid kind" in str(error)


def test_flat_error_body_raises_api_error_with_code() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401, json={"code": "UNAUTHORIZED", "message": "missing or invalid key"}
        )

    client = RecordingTransport(handler).client()
    with pytest.raises(ProvonAPIError) as exc_info:
        client.evaluate_tool_call(name="bash", conversation_id="conv_1")

    assert exc_info.value.status_code == 401
    assert exc_info.value.code == "UNAUTHORIZED"
    assert "invalid key" in str(exc_info.value)


def test_5xx_with_non_json_body_uses_fallback_message() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="Service Unavailable")

    client = RecordingTransport(handler).client()
    with pytest.raises(ProvonAPIError) as exc_info:
        client.evaluate_tool_call(name="bash", conversation_id="conv_1")

    assert exc_info.value.status_code == 503
    assert exc_info.value.code is None
    assert "503" in str(exc_info.value)


def test_timeout_is_wrapped_as_provon_timeout() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out")

    client = RecordingTransport(handler).client(timeout=0.01)
    with pytest.raises(ProvonTimeout):
        client.evaluate_tool_call(name="bash", conversation_id="conv_1")


def test_network_error_is_wrapped_as_provon_network_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    client = RecordingTransport(handler).client()
    with pytest.raises(ProvonNetworkError):
        client.evaluate_tool_call(name="bash", conversation_id="conv_1")


def test_context_manager_closes_client() -> None:
    transport = httpx.MockTransport(lambda request: json_response(SAMPLE_RESPONSE))
    with Provon(api_key=API_KEY, transport=transport) as client:
        result = client.evaluate_tool_call(name="bash", conversation_id="conv_1")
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
