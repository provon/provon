"""Tests for fail-mode aware guard enforcement semantics."""

import json
from typing import Any, Dict, List

import httpx
import pytest

from provon import (
    EnforcementResult,
    EvaluateResult,
    Provon,
    ProvonAPIError,
    ProvonError,
    ProvonNetworkError,
    ProvonTimeout,
    action_hash,
)

API_KEY = "pvk_test_secret_key"
BASE_URL = "https://api.provon.dev"

TOOL_CALL: Dict[str, Any] = {
    "kind": "shell",
    "name": "Bash",
    "arguments": {"command": "rm -rf build"},
}


def response_for(tool_call: Dict[str, Any], **overrides: Any) -> Dict[str, Any]:
    payload: Dict[str, Any] = {
        "evaluationId": "rev_1",
        "status": "completed",
        "cursor": "cur_next",
        "decision": "allow",
        "mode": "enforce",
        "callId": "call_1",
        "actionHash": action_hash(
            tool_call["kind"], tool_call["name"], tool_call.get("arguments")
        ),
        "matched": False,
        "wouldBlock": False,
        "wouldAsk": False,
        "decisionSource": "none",
        "assessment": None,
        "rule": None,
        "reason": None,
        "failure": None,
        "durationMs": 12,
    }
    payload.update(overrides)
    return payload


def make_client(
    handler: Any, **kwargs: Any
) -> tuple:
    requests: List[httpx.Request] = []

    def recording(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return handler(request, len(requests))

    options: Dict[str, Any] = {
        "api_key": API_KEY,
        "base_url": BASE_URL,
        "transport": httpx.MockTransport(recording),
    }
    options.update(kwargs)
    return Provon(**options), requests


def request_body(request: httpx.Request) -> Dict[str, Any]:
    return json.loads(request.content.decode("utf-8"))


def test_verified_completed_allow_result() -> None:
    client, _ = make_client(
        lambda request, index: httpx.Response(200, json=response_for(TOOL_CALL))
    )

    enforced = client.enforce_tool_call(
        name="Bash",
        conversation_id="conv_1",
        kind="shell",
        arguments={"command": "rm -rf build"},
    )

    assert isinstance(enforced, EnforcementResult)
    assert enforced.decision == "allow"
    assert enforced.allowed is True
    assert enforced.denied is False
    assert enforced.failed is False
    assert enforced.reason is None
    assert enforced.status == "completed"
    assert isinstance(enforced.result, EvaluateResult)
    assert enforced.result.decision == "allow"
    assert enforced.error is None


def test_action_hash_mismatch_or_missing_denies() -> None:
    for action_hash_value in ("sha256:other", None):
        payload = response_for(TOOL_CALL, actionHash=action_hash_value)
        client, _ = make_client(
            lambda request, index, payload=payload: httpx.Response(200, json=payload)
        )
        enforced = client.enforce_tool_call(
            name="Bash",
            conversation_id="conv_1",
            kind="shell",
            arguments=TOOL_CALL["arguments"],
        )
        assert enforced.decision == "deny"
        assert enforced.allowed is False
        assert enforced.failed is True
        assert enforced.reason == "Provon guard returned a decision for a different action."
        assert enforced.status == "completed"
        assert enforced.result is not None
        assert enforced.error is None


def test_ask_is_denied_by_default_and_returned_when_configured() -> None:
    payload = response_for(TOOL_CALL, decision="ask", reason="Needs confirmation.")
    client, _ = make_client(
        lambda request, index: httpx.Response(200, json=payload)
    )

    denied = client.enforce_tool_call(
        name="Bash",
        conversation_id="conv_1",
        kind="shell",
        arguments=TOOL_CALL["arguments"],
    )
    assert denied.decision == "deny"
    assert denied.reason == "Needs confirmation."
    assert denied.failed is False
    assert denied.status == "completed"
    assert denied.result is not None and denied.result.decision == "ask"

    returned = client.enforce_tool_call(
        name="Bash",
        conversation_id="conv_1",
        kind="shell",
        arguments=TOOL_CALL["arguments"],
        on_ask="return",
    )
    assert returned.decision == "ask"
    assert returned.reason == "Needs confirmation."
    assert returned.allowed is False
    assert returned.denied is False
    assert returned.failed is False


def test_ask_without_reason_uses_confirmation_message() -> None:
    payload = response_for(TOOL_CALL, decision="ask", reason=None)
    client, _ = make_client(
        lambda request, index: httpx.Response(200, json=payload)
    )
    enforced = client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert enforced.decision == "deny"
    assert enforced.reason == "Confirmation required before running this tool call."


def test_fail_mode_handles_transport_timeout_and_invalid_response() -> None:
    def raise_network(request: httpx.Request, index: int) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    open_client, _ = make_client(raise_network, fail_mode="open")
    opened = open_client.enforce_tool_call(
        name="Bash", conversation_id="conv_1", kind="shell", arguments=TOOL_CALL["arguments"]
    )
    assert opened.decision == "allow"
    assert opened.allowed is True
    assert opened.failed is True
    assert opened.reason is None
    assert opened.status is None
    assert opened.result is None
    assert isinstance(opened.error, ProvonNetworkError)

    closed_client, _ = make_client(raise_network, fail_mode="closed")
    closed = closed_client.enforce_tool_call(
        name="Bash", conversation_id="conv_1", kind="shell", arguments=TOOL_CALL["arguments"]
    )
    assert closed.decision == "deny"
    assert closed.allowed is False
    assert closed.failed is True
    assert closed.reason is not None and "connection refused" in closed.reason
    assert isinstance(closed.error, ProvonNetworkError)

    def raise_timeout(request: httpx.Request, index: int) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    timeout_client, _ = make_client(raise_timeout, fail_mode="closed")
    timed_out = timeout_client.enforce_tool_call(
        name="Bash",
        conversation_id="conv_1",
        kind="shell",
        arguments=TOOL_CALL["arguments"],
        timeout=0.5,
    )
    assert timed_out.decision == "deny"
    assert timed_out.failed is True
    assert isinstance(timed_out.error, ProvonTimeout)
    assert timed_out.reason is not None and "0.5" in timed_out.reason

    invalid_client, _ = make_client(
        lambda request, index: httpx.Response(200, text="not json"),
        fail_mode="closed",
    )
    invalid = invalid_client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert invalid.decision == "deny"
    assert invalid.failed is True
    assert isinstance(invalid.error, ProvonError)
    assert invalid.reason is not None and "not valid JSON" in invalid.reason

    open_invalid_client, _ = make_client(
        lambda request, index: httpx.Response(200, text="not json"),
        fail_mode="open",
    )
    open_invalid = open_invalid_client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert open_invalid.decision == "allow"
    assert open_invalid.failed is True
    assert open_invalid.reason is None
    assert isinstance(open_invalid.error, ProvonError)


def test_auth_and_payload_errors_always_deny() -> None:
    def nested_error(status: int, code: str, message: str) -> Any:
        return lambda request, index: httpx.Response(
            status,
            json={"error": {"code": code, "message": message, "details": {}}},
        )

    for status, code, message in (
        (401, "UNAUTHORIZED", "missing or invalid key"),
        (403, "FORBIDDEN", "API key missing capability: guard:invoke"),
    ):
        client, _ = make_client(nested_error(status, code, message), fail_mode="open")
        enforced = client.enforce(
            {"conversationId": "conv_1", "toolCall": TOOL_CALL}
        )
        assert enforced.decision == "deny"
        assert enforced.allowed is False
        assert enforced.failed is True
        assert enforced.reason == message
        assert enforced.status is None
        assert enforced.result is None
        assert isinstance(enforced.error, ProvonAPIError)

    client, _ = make_client(
        nested_error(413, "GUARD_PAYLOAD_TOO_LARGE", "Guard request is too large"),
        fail_mode="open",
    )
    too_large = client.enforce({"conversationId": "conv_1", "toolCall": TOOL_CALL})
    assert too_large.decision == "deny"
    assert too_large.failed is True
    assert too_large.reason == "Guard request is too large"
    assert isinstance(too_large.error, ProvonAPIError)

    bare_client, _ = make_client(
        lambda request, index: httpx.Response(413, text="Payload Too Large"),
        fail_mode="open",
    )
    bare = bare_client.enforce({"conversationId": "conv_1", "toolCall": TOOL_CALL})
    assert bare.decision == "deny"
    assert bare.failed is True
    assert bare.reason == "Tool call is too large for guardrail evaluation."


def test_other_api_errors_follow_fail_mode() -> None:
    def server_error(request: httpx.Request, index: int) -> httpx.Response:
        return httpx.Response(
            503,
            json={"error": {"code": "SETTINGS_UNAVAILABLE", "message": "settings down"}},
        )

    open_client, _ = make_client(server_error, fail_mode="open")
    opened = open_client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert opened.decision == "allow"
    assert opened.failed is True
    assert opened.reason is None
    assert isinstance(opened.error, ProvonAPIError)

    closed_client, _ = make_client(server_error, fail_mode="closed")
    closed = closed_client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert closed.decision == "deny"
    assert closed.failed is True
    assert closed.reason == "settings down"
    assert isinstance(closed.error, ProvonAPIError)


def test_not_evaluated_respects_fail_mode() -> None:
    payload = response_for(
        TOOL_CALL,
        status="not_evaluated",
        decision="allow",
        notEvaluatedReason="missing_root_instruction",
        reason="No root instruction.",
    )
    open_client, _ = make_client(
        lambda request, index: httpx.Response(200, json=payload), fail_mode="open"
    )
    opened = open_client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert opened.decision == "allow"
    assert opened.allowed is True
    assert opened.failed is True
    assert opened.status == "not_evaluated"
    assert opened.reason == "No root instruction."

    closed_client, _ = make_client(
        lambda request, index: httpx.Response(200, json=payload), fail_mode="closed"
    )
    closed = closed_client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert closed.decision == "deny"
    assert closed.allowed is False
    assert closed.failed is True
    assert closed.status == "not_evaluated"
    assert closed.reason == "No root instruction."

    ask_payload = response_for(
        TOOL_CALL, status="not_evaluated", decision="ask", reason=None
    )
    ask_client, _ = make_client(
        lambda request, index: httpx.Response(200, json=ask_payload), fail_mode="open"
    )
    asked = ask_client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert asked.decision == "deny"
    assert asked.failed is True
    assert asked.reason == "Confirmation required before running this tool call."


def test_not_evaluated_closed_without_reason_uses_default_reason() -> None:
    payload = response_for(
        TOOL_CALL, status="not_evaluated", decision="allow", reason=None
    )
    client, _ = make_client(
        lambda request, index: httpx.Response(200, json=payload), fail_mode="closed"
    )
    enforced = client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert enforced.decision == "deny"
    assert enforced.failed is True
    assert enforced.reason == "Guardrail evaluation did not run."


@pytest.mark.parametrize("status", ["failed", "timed_out", "aborted"])
def test_failed_status_respects_server_decision_and_reason(status: str) -> None:
    payload = response_for(
        TOOL_CALL,
        status=status,
        decision="deny",
        reason="Server policy blocked.",
        failure={"kind": "unavailable", "retryable": True, "message": "model down"},
    )
    client, _ = make_client(
        lambda request, index: httpx.Response(200, json=payload)
    )
    enforced = client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert enforced.decision == "deny"
    assert enforced.failed is True
    assert enforced.status == status
    assert enforced.reason == "Server policy blocked."


def test_failed_status_uses_failure_message_when_reason_missing() -> None:
    payload = response_for(
        TOOL_CALL,
        status="failed",
        decision="allow",
        reason=None,
        failure={"kind": "unavailable", "retryable": True, "message": "model down"},
    )
    client, _ = make_client(
        lambda request, index: httpx.Response(200, json=payload)
    )
    enforced = client.enforce(
        {"conversationId": "conv_1", "toolCall": TOOL_CALL}
    )
    assert enforced.decision == "allow"
    assert enforced.allowed is True
    assert enforced.failed is True
    assert enforced.status == "failed"
    assert enforced.reason == "model down"


def test_failed_ask_uses_on_ask_policy() -> None:
    payload = response_for(
        TOOL_CALL,
        status="timed_out",
        decision="ask",
        reason="Timed out; confirm or deny.",
        failure={"kind": "timeout", "retryable": True, "message": "deadline"},
    )
    client, _ = make_client(
        lambda request, index: httpx.Response(200, json=payload)
    )
    denied = client.enforce_tool_call(
        name="Bash",
        conversation_id="conv_1",
        kind="shell",
        arguments=TOOL_CALL["arguments"],
    )
    assert denied.decision == "deny"
    assert denied.failed is True
    assert denied.reason == "Timed out; confirm or deny."

    returned = client.enforce_tool_call(
        name="Bash",
        conversation_id="conv_1",
        kind="shell",
        arguments=TOOL_CALL["arguments"],
        on_ask="return",
    )
    assert returned.decision == "ask"
    assert returned.failed is True
    assert returned.reason == "Timed out; confirm or deny."


def test_cursor_rejection_retries_once_without_cursor() -> None:
    def handler(request: httpx.Request, index: int) -> httpx.Response:
        body = request_body(request)
        if "cursor" in body:
            return httpx.Response(
                400,
                json={
                    "error": {
                        "code": "INVALID_GUARD_REQUEST",
                        "message": "cursor does not match conversationId",
                        "details": {"field": "cursor"},
                    }
                },
            )
        assert request.headers["x-call"] == "1"
        return httpx.Response(200, json=response_for(body["toolCall"]))

    client, requests = make_client(handler)
    envelope = {"conversationId": "conv_1", "cursor": "stale", "toolCall": TOOL_CALL}

    enforced = client.enforce(envelope, headers={"x-call": "1"})

    assert len(requests) == 2
    assert request_body(requests[0])["cursor"] == "stale"
    assert "cursor" not in request_body(requests[1])
    assert enforced.decision == "allow"
    assert enforced.failed is False
    assert enforced.status == "completed"


def test_cursor_rejection_without_cursor_is_not_retried() -> None:
    def handler(request: httpx.Request, index: int) -> httpx.Response:
        return httpx.Response(
            400,
            json={
                "error": {
                    "code": "INVALID_GUARD_REQUEST",
                    "message": "bad cursor",
                    "details": {"field": "cursor"},
                }
            },
        )

    client, requests = make_client(handler, fail_mode="open")
    enforced = client.enforce({"conversationId": "conv_1", "toolCall": TOOL_CALL})
    assert len(requests) == 1
    assert enforced.decision == "allow"
    assert enforced.failed is True
    assert isinstance(enforced.error, ProvonAPIError)


def test_cursor_retry_failure_is_mapped_through_fail_mode() -> None:
    def handler(request: httpx.Request, index: int) -> httpx.Response:
        if index == 1:
            return httpx.Response(
                400,
                json={
                    "error": {
                        "code": "INVALID_GUARD_REQUEST",
                        "message": "cursor does not match conversationId",
                        "details": {"field": "cursor"},
                    }
                },
            )
        return httpx.Response(
            500,
            json={"error": {"code": "INTERNAL_ERROR", "message": "retry failed"}},
        )

    client, requests = make_client(handler, fail_mode="closed")
    enforced = client.enforce(
        {"conversationId": "conv_1", "cursor": "stale", "toolCall": TOOL_CALL}
    )
    assert len(requests) == 2
    assert enforced.decision == "deny"
    assert enforced.failed is True
    assert enforced.reason == "retry failed"
    assert isinstance(enforced.error, ProvonAPIError)


def test_non_cursor_400_is_not_retried() -> None:
    def handler(request: httpx.Request, index: int) -> httpx.Response:
        return httpx.Response(
            400,
            json={
                "error": {
                    "code": "INVALID_GUARD_REQUEST",
                    "message": "invalid kind",
                    "details": {"field": "toolCall.kind"},
                }
            },
        )

    client, requests = make_client(handler, fail_mode="closed")
    enforced = client.enforce(
        {"conversationId": "conv_1", "cursor": "stale", "toolCall": TOOL_CALL}
    )
    assert len(requests) == 1
    assert enforced.decision == "deny"
    assert enforced.failed is True
    assert enforced.reason == "invalid kind"


def test_enforce_tool_call_builds_full_envelope() -> None:
    captured: List[Dict[str, Any]] = []

    def handler(request: httpx.Request, index: int) -> httpx.Response:
        body = request_body(request)
        captured.append(body)
        return httpx.Response(200, json=response_for(body["toolCall"]))

    client, _ = make_client(handler)
    enforced = client.enforce_tool_call(
        name="mcp__srv__search",
        conversation_id="conv_123",
        kind="mcp",
        arguments={"query": "provon"},
        call_id="call_9",
        cwd="/repo",
        justification="Search the docs.",
        cursor="cur_prev",
        source="codex",
        delta=[{"id": "u1", "role": "user", "content": "Find the docs."}],
        retained_user_instructions=["Keep it short."],
        is_compacted=True,
        runtime={"sandboxMode": "workspace-write", "network": "restricted"},
        agent={"origin": "main", "delegationDepth": 0},
        workspace={"cwd": "/repo", "gitBranch": "feat/x"},
        project_instructions=[{"path": "/repo/AGENTS.md", "text": "Do not touch migrations."}],
        mcp={"server": "srv", "tool": "search"},
        arguments_truncated=False,
    )

    assert enforced.decision == "allow"
    assert captured[0] == {
        "conversationId": "conv_123",
        "cursor": "cur_prev",
        "source": "codex",
        "delta": [{"id": "u1", "kind": "user", "source": "root_user", "text": "Find the docs."}],
        "retainedUserInstructions": ["Keep it short."],
        "isCompacted": True,
        "toolCall": {
            "kind": "mcp",
            "name": "mcp__srv__search",
            "callId": "call_9",
            "arguments": {"query": "provon"},
            "cwd": "/repo",
            "justification": "Search the docs.",
            "mcp": {"server": "srv", "tool": "search"},
            "argumentsTruncated": False,
        },
        "runtime": {"sandboxMode": "workspace-write", "network": "restricted"},
        "agent": {"origin": "main", "delegationDepth": 0},
        "workspace": {"cwd": "/repo", "gitBranch": "feat/x"},
        "projectInstructions": [{"path": "/repo/AGENTS.md", "text": "Do not touch migrations."}],
    }
