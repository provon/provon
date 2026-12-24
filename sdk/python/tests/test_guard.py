"""Tests for the guard decision route family."""

from datetime import datetime
from typing import Any, Dict

import httpx
import pytest

from provon import (
    GuardEnforcementError,
    GuardRequest,
    McpTarget,
    NetworkTarget,
    Provon,
    ProvonError,
    ToolCall,
    WorkspaceInfo,
    assistant_message,
    user_message,
)
from tests.helpers import (
    RecordingTransport,
    action_hash_for_request,
    evaluation_fixture,
    json_response,
    signed_guard_handler,
)


def shell_call(**overrides: Any) -> ToolCall:
    fields: Dict[str, Any] = {
        "kind": "shell",
        "name": "Bash",
        "arguments": {"command": "npm test"},
    }
    fields.update(overrides)
    return ToolCall(**fields)


def test_guard_decide_normalizes_request_and_returns_allow_verdict() -> None:
    recorder = RecordingTransport(signed_guard_handler())
    client = recorder.client()
    verdict = client.guard.decide(
        GuardRequest(
            conversation_id="conv_1",
            tool_call=shell_call(name="  Bash  "),
            delta=[
                user_message("Run tests", id="m1"),
                assistant_message("Sure", id="m2"),
            ],
            source="claude",
            workspace=WorkspaceInfo(cwd="/repo"),
        )
    )
    assert verdict.decision == "allow"
    assert verdict.allowed is True
    assert verdict.failed is False
    assert verdict.reason is None
    assert verdict.error is None
    assert verdict.evaluation is not None
    assert verdict.evaluation.allowed is True

    request = recorder.requests[0]
    assert request.method == "POST"
    assert str(request.url) == "https://api.provon.dev/v1/guard"
    assert request.headers["Authorization"] == "Bearer pvk_test"
    assert request.headers["x-provon-record-decision"] == "1"
    assert "x-otel-trace-id" not in request.headers
    assert recorder.body() == {
        "conversationId": "conv_1",
        "toolCall": {
            "kind": "shell",
            "name": "Bash",
            "arguments": {"command": "npm test"},
        },
        "delta": [
            {"kind": "user", "source": "root_user", "text": "Run tests", "id": "m1"},
            {"kind": "assistant", "text": "Sure", "id": "m2"},
        ],
        "source": "claude",
        "workspace": {"cwd": "/repo"},
    }


def test_guard_decide_project_trace_and_record_decision_options() -> None:
    recorder = RecordingTransport(signed_guard_handler())
    client = recorder.client()
    client.guard.decide(
        GuardRequest(conversation_id="conv_1", tool_call=shell_call()),
        project_id="proj 1",
        trace_id="a" * 32,
        parent_span_id="b" * 16,
        record_decision=False,
        headers={"x-call": "1"},
    )
    request = recorder.requests[0]
    assert str(request.url) == "https://api.provon.dev/v1/projects/proj%201/guard"
    assert request.headers["x-otel-trace-id"] == "a" * 32
    assert request.headers["x-otel-parent-span-id"] == "b" * 16
    assert request.headers["x-call"] == "1"
    assert "x-provon-record-decision" not in request.headers


def test_guard_decide_respects_static_record_decision_header() -> None:
    recorder = RecordingTransport(signed_guard_handler())
    client = recorder.client(headers={"X-Provon-Record-Decision": "0"})
    client.guard.decide(GuardRequest(conversation_id="conv_1", tool_call=shell_call()))
    assert recorder.requests[0].headers["x-provon-record-decision"] == "0"


def test_guard_decide_flattens_conditional_tool_calls_and_rejects_misplaced_fields() -> None:
    recorder = RecordingTransport(signed_guard_handler())
    client = recorder.client()

    client.guard.decide(
        GuardRequest(
            conversation_id="conv_1",
            tool_call=ToolCall(
                kind="mcp",
                name="search",
                mcp=McpTarget(server="github", tool="search", connector="github"),
                arguments={"query": "repo:provon"},
            ),
        )
    )
    assert recorder.body(0) == {
        "conversationId": "conv_1",
        "toolCall": {
            "kind": "mcp",
            "name": "search",
            "arguments": {"query": "repo:provon"},
            "mcp": {"server": "github", "tool": "search", "connector": "github"},
        },
    }

    client.guard.decide(
        GuardRequest(
            conversation_id="conv_1",
            tool_call=ToolCall(
                kind="network",
                name="fetch",
                network=NetworkTarget(host="example.com", protocol="https", port=443),
            ),
        )
    )
    assert recorder.body(1)["toolCall"] == {
        "kind": "network",
        "name": "fetch",
        "arguments": {},
        "network": {"host": "example.com", "protocol": "https", "port": 443},
    }

    client.guard.decide(
        GuardRequest(
            conversation_id="conv_1",
            tool_call=ToolCall(kind="file_write", name="Write", files=["/repo/a.ts"]),
        )
    )
    assert recorder.body(2)["toolCall"] == {
        "kind": "file_write",
        "name": "Write",
        "arguments": {},
        "files": ["/repo/a.ts"],
    }

    before = len(recorder.requests)
    with pytest.raises(ProvonError) as missing_mcp:
        client.guard.decide(
            GuardRequest(conversation_id="conv_1", tool_call=ToolCall(kind="mcp", name="search"))
        )
    assert missing_mcp.value.code == "invalid_request"
    with pytest.raises(ProvonError) as misplaced_mcp:
        client.guard.decide(
            GuardRequest(
                conversation_id="conv_1",
                tool_call=ToolCall(
                    kind="shell", name="Bash", mcp=McpTarget(server="github")
                ),
            )
        )
    assert misplaced_mcp.value.code == "invalid_request"
    with pytest.raises(ProvonError) as missing_network:
        client.guard.decide(
            GuardRequest(
                conversation_id="conv_1",
                tool_call=ToolCall(kind="network", name="fetch"),
            )
        )
    assert missing_network.value.code == "invalid_request"
    assert len(recorder.requests) == before


@pytest.mark.parametrize(
    "bad_argument",
    [
        {"at": datetime(2026, 1, 1)},
        {"score": float("nan")},
        {"items": {1, 2}},
        {"payload": b"bytes"},
    ],
)
def test_guard_decide_rejects_non_json_arguments_before_request(bad_argument: Any) -> None:
    recorder = RecordingTransport(signed_guard_handler())
    client = recorder.client()
    with pytest.raises(ProvonError) as caught:
        client.guard.decide(
            GuardRequest(
                conversation_id="conv_1",
                tool_call=shell_call(arguments=bad_argument),
            ),
            on_failure="open",
        )
    assert caught.value.code == "invalid_request"
    assert len(recorder.requests) == 0


def test_guard_decide_applies_failure_handling() -> None:
    def api_failure(_: httpx.Request) -> httpx.Response:
        return json_response(
            {"error": {"code": "SETTINGS_UNAVAILABLE", "message": "settings down"}}, 503
        )

    request = GuardRequest(conversation_id="conv_1", tool_call=shell_call())

    throwing = RecordingTransport(api_failure).client()
    with pytest.raises(ProvonError) as caught:
        throwing.guard.decide(request)
    assert caught.value.code == "SETTINGS_UNAVAILABLE"
    assert caught.value.status == 503
    assert str(caught.value) == "settings down"

    open_client = RecordingTransport(api_failure).client(failure_handling="open")
    open_verdict = open_client.guard.decide(request)
    assert open_verdict.decision == "allow"
    assert open_verdict.allowed is True
    assert open_verdict.failed is True
    assert open_verdict.reason is None
    assert open_verdict.evaluation is None
    assert open_verdict.error == GuardEnforcementError(
        code="SETTINGS_UNAVAILABLE", message="settings down", status=503
    )

    closed_client = RecordingTransport(api_failure).client(failure_handling="closed")
    closed_verdict = closed_client.guard.decide(request)
    assert closed_verdict.decision == "deny"
    assert closed_verdict.allowed is False
    assert closed_verdict.failed is True
    assert closed_verdict.reason == "settings down"
    assert closed_verdict.evaluation is None
    assert closed_verdict.error is not None
    assert closed_verdict.error.code == "SETTINGS_UNAVAILABLE"


def test_guard_decide_always_denies_auth_and_payload_rejections() -> None:
    request = GuardRequest(conversation_id="conv_1", tool_call=shell_call())
    for status in (401, 403, 413):
        recorder = RecordingTransport(
            lambda _: json_response({"message": "blocked"}, status)
        )
        client = recorder.client(failure_handling="open")
        verdict = client.guard.decide(request)
        assert verdict.decision == "deny"
        assert verdict.allowed is False
        assert verdict.failed is True
        assert verdict.reason == "blocked"
        assert verdict.error is not None
        assert verdict.error.status == status
        assert verdict.error.message == "blocked"

    fallback = RecordingTransport(
        lambda _: json_response({"error": {"code": "PAYLOAD_TOO_LARGE"}}, 413)
    ).client(failure_handling="open")
    verdict = fallback.guard.decide(request)
    assert verdict.decision == "deny"
    assert verdict.reason == "Tool call is too large for guardrail evaluation."


def test_guard_decide_maps_network_and_timeout_failures() -> None:
    request = GuardRequest(conversation_id="conv_1", tool_call=shell_call())

    def network_failure(_: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom")

    network_client = RecordingTransport(network_failure).client(failure_handling="open")
    network_verdict = network_client.guard.decide(request)
    assert network_verdict.decision == "allow"
    assert network_verdict.failed is True
    assert network_verdict.error is not None
    assert network_verdict.error.code == "network_error"

    def timeout_failure(_: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow")

    timeout_client = RecordingTransport(timeout_failure).client()
    with pytest.raises(ProvonError) as caught:
        timeout_client.guard.decide(request)
    assert caught.value.code == "timeout"

    with pytest.raises(ProvonError) as invalid_timeout:
        timeout_client.guard.decide(request, timeout=0)
    assert invalid_timeout.value.code == "invalid_request"


def test_guard_decide_classifies_statuses_and_ask_policy() -> None:
    request = GuardRequest(conversation_id="conv_1", tool_call=shell_call())

    recorder = RecordingTransport(
        signed_guard_handler(status="not_evaluated", decision="allow")
    )
    client = recorder.client()
    verdict = client.guard.decide(request)
    assert verdict.decision == "allow"
    assert verdict.allowed is True
    assert verdict.failed is True
    assert verdict.evaluation is not None
    assert verdict.evaluation.status == "not_evaluated"

    closed = client.guard.decide(request, on_failure="closed")
    assert closed.decision == "deny"
    assert closed.allowed is False
    assert closed.failed is True
    assert closed.reason == "Guardrail evaluation did not run."
    assert closed.evaluation is not None and closed.evaluation.status == "not_evaluated"

    opened = client.guard.decide(request, on_failure="open")
    assert opened.decision == "allow" and opened.failed is True

    failed_recorder = RecordingTransport(
        signed_guard_handler(
            status="failed",
            decision="deny",
            reason=None,
            failure={"kind": "timeout", "retryable": True, "message": "review timed out"},
        )
    )
    failed = failed_recorder.client().guard.decide(request)
    assert failed.decision == "deny"
    assert failed.failed is True
    assert failed.reason == "review timed out"

    ask_recorder = RecordingTransport(signed_guard_handler(decision="ask", reason=None))
    ask_client = ask_recorder.client()
    default_ask = ask_client.guard.decide(request)
    assert default_ask.decision == "deny"
    assert default_ask.allowed is False
    assert default_ask.failed is False
    assert default_ask.reason == "Confirmation required before running this tool call."
    surfaced = ask_client.guard.decide(request, on_ask="return")
    assert surfaced.decision == "ask"
    assert surfaced.allowed is False
    assert surfaced.failed is False


def test_guard_decide_denies_action_hash_mismatch() -> None:
    recorder = RecordingTransport(
        lambda _: json_response(evaluation_fixture("sha256:deadbeef"))
    )
    client = recorder.client()
    verdict = client.guard.decide(
        GuardRequest(conversation_id="conv_1", tool_call=shell_call()),
        on_failure="throw",
    )
    assert verdict.decision == "deny"
    assert verdict.allowed is False
    assert verdict.failed is True
    assert verdict.evaluation is None
    assert verdict.reason == "Provon guard returned a decision for a different action."
    assert verdict.error == GuardEnforcementError(
        code="action_hash_mismatch",
        message="Provon guard returned a decision for a different action.",
    )


def test_guard_decide_handles_malformed_success_response() -> None:
    malformed = RecordingTransport(
        lambda _: json_response({"evaluationId": "ev_1", "decision": "allow"})
    )
    request = GuardRequest(conversation_id="conv_1", tool_call=shell_call())
    with pytest.raises(ProvonError) as caught:
        malformed.client().guard.decide(request)
    assert caught.value.code == "invalid_response"

    open_client = RecordingTransport(
        lambda _: json_response({"evaluationId": "ev_1", "decision": "allow"})
    ).client(failure_handling="open")
    verdict = open_client.guard.decide(request)
    assert verdict.decision == "allow"
    assert verdict.failed is True
    assert verdict.error is not None and verdict.error.code == "invalid_response"


def test_guard_decide_retries_cursor_rejection_without_cursor() -> None:
    calls = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["count"] += 1
        if calls["count"] == 1:
            return json_response(
                {
                    "error": {
                        "code": "INVALID_GUARD_REQUEST",
                        "message": "cursor does not match conversationId",
                        "details": {"field": "cursor"},
                    }
                },
                400,
            )
        return json_response(
            evaluation_fixture(action_hash_for_request(request), cursor="cur_new")
        )

    recorder = RecordingTransport(handler)
    verdict = recorder.client().guard.decide(
        GuardRequest(conversation_id="conv_1", cursor="stale", tool_call=shell_call())
    )
    assert verdict.decision == "allow"
    assert len(recorder.requests) == 2
    assert recorder.body(0)["cursor"] == "stale"
    assert "cursor" not in recorder.body(1)


def test_guard_decide_envelope_validates_and_verifies_action_hash() -> None:
    recorder = RecordingTransport(signed_guard_handler())
    client = recorder.client()
    envelope: Dict[str, Any] = {
        "conversationId": "conv_raw",
        "toolCall": {
            "kind": "shell",
            "name": "Bash",
            "arguments": {"command": "npm test"},
        },
        "delta": [{"kind": "user", "source": "root_user", "text": "run"}],
    }
    verdict = client.guard.decide_envelope(envelope)
    assert verdict.decision == "allow"
    assert recorder.body() == envelope

    with pytest.raises(ProvonError) as caught:
        client.guard.decide_envelope({"conversationId": "conv_raw"})
    assert caught.value.code == "invalid_request"


def test_guard_options_and_client_configuration_validation() -> None:
    recorder = RecordingTransport(signed_guard_handler())
    client = recorder.client()
    request = GuardRequest(conversation_id="conv_1", tool_call=shell_call())

    for kwargs in (
        {"on_ask": "maybe"},
        {"on_failure": "sometimes"},
        {"timeout": 0},
        {"project_id": ""},
    ):
        with pytest.raises(ProvonError) as caught:
            client.guard.decide(request, **kwargs)  # type: ignore[arg-type]
        assert caught.value.code == "invalid_request"

    assert client.failure_handling == "throw"
    with pytest.raises(ProvonError) as empty_key:
        Provon(api_key="")
    assert empty_key.value.code == "invalid_configuration"
    with pytest.raises(ProvonError) as bad_timeout:
        Provon(api_key="pvk", timeout=0)
    assert bad_timeout.value.code == "invalid_configuration"
    with pytest.raises(ProvonError) as bad_handling:
        Provon(api_key="pvk", failure_handling="sometimes")
    assert bad_handling.value.code == "invalid_configuration"
    with pytest.raises(ProvonError) as bad_base:
        Provon(api_key="pvk", base_url="/")
    assert bad_base.value.code == "invalid_configuration"
