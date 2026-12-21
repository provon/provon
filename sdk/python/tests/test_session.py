"""Tests for GuardSession stateful conversation handling."""

import json
from copy import deepcopy
from typing import Any, Dict, List, Optional, Tuple

import httpx
import pytest

from provon import (
    EnforcementResult,
    GuardSession,
    GuardSessionState,
    InMemoryGuardSessionStore,
    Provon,
    ProvonAPIError,
    ProvonNetworkError,
    action_hash,
)

API_KEY = "pvk_test_secret_key"
BASE_URL = "https://api.provon.dev"


def payload_for(body: Dict[str, Any], **overrides: Any) -> Dict[str, Any]:
    tool = body["toolCall"]
    payload: Dict[str, Any] = {
        "evaluationId": "rev_1",
        "status": "completed",
        "cursor": "cur_next",
        "decision": "allow",
        "mode": "enforce",
        "callId": "call_1",
        "actionHash": action_hash(tool["kind"], tool["name"], tool.get("arguments")),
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


def make_client(handler: Any, **kwargs: Any) -> Tuple[Provon, List[httpx.Request]]:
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


def success_handler(cursor: Optional[str] = "cur_next") -> Any:
    def handler(request: httpx.Request, index: int) -> httpx.Response:
        body = request_body(request)
        overrides: Dict[str, Any] = {}
        if cursor is not None:
            overrides["cursor"] = cursor
        return httpx.Response(200, json=payload_for(body, **overrides))

    return handler


class RecordingStore:
    def __init__(self, initial: Optional[GuardSessionState] = None) -> None:
        self.states: Dict[str, GuardSessionState] = {}
        if initial is not None:
            self.states["conv_cursor"] = deepcopy(initial)
        self.loads = 0
        self.saves: List[GuardSessionState] = []

    def load(self, conversation_id: str) -> Optional[GuardSessionState]:
        self.loads += 1
        state = self.states.get(conversation_id)
        return deepcopy(state) if state is not None else None

    def save(self, conversation_id: str, state: GuardSessionState) -> None:
        snapshot = deepcopy(state)
        self.states[conversation_id] = snapshot
        self.saves.append(snapshot)


def test_session_persists_cursor_delivered_ids_and_root_instructions() -> None:
    store = InMemoryGuardSessionStore()
    cursors = ["cur_1", "cur_2"]

    def handler(request: httpx.Request, index: int) -> httpx.Response:
        body = request_body(request)
        return httpx.Response(200, json=payload_for(body, cursor=cursors[index - 1]))

    client, requests = make_client(handler)
    session = GuardSession(
        client,
        "conv_1",
        source="codex",
        runtime={"sandboxMode": "workspace-write"},
        store=store,
    )
    assert session.client is client
    assert session.conversation_id == "conv_1"
    assert session.store is store

    delta = [
        {"id": "r1", "role": "user", "content": "List files."},
        {"id": "a1", "role": "assistant", "content": "Checking."},
    ]
    session.evaluate_tool_call(
        "Bash",
        kind="shell",
        arguments={"command": "ls"},
        delta=delta,
    )

    first = request_body(requests[0])
    assert first == {
        "conversationId": "conv_1",
        "source": "codex",
        "runtime": {"sandboxMode": "workspace-write"},
        "delta": [
            {"id": "r1", "kind": "user", "source": "root_user", "text": "List files."},
            {"id": "a1", "kind": "assistant", "text": "Checking."},
        ],
        "retainedUserInstructions": [],
        "isCompacted": False,
        "toolCall": {
            "kind": "shell",
            "name": "Bash",
            "arguments": {"command": "ls"},
        },
    }
    assert "cursor" not in first
    state1 = store.load("conv_1")
    assert state1 == GuardSessionState(
        cursor="cur_1",
        delivered_ids=["r1", "a1"],
        root_instructions=["List files."],
        next_sequence=0,
        compacted=False,
    )

    session.evaluate_tool_call(
        "Bash",
        kind="shell",
        arguments={"command": "ls"},
        delta=[*delta, {"id": "a2", "role": "assistant", "content": "Done."}],
    )
    second = request_body(requests[1])
    assert second["cursor"] == "cur_1"
    assert second["delta"] == [{"id": "a2", "kind": "assistant", "text": "Done."}]
    assert second["retainedUserInstructions"] == ["List files."]
    assert store.load("conv_1") == GuardSessionState(
        cursor="cur_2",
        delivered_ids=["r1", "a1", "a2"],
        root_instructions=["List files."],
        next_sequence=0,
        compacted=False,
    )


def test_session_accepts_raw_wire_delta_entries() -> None:
    client, requests = make_client(success_handler())
    session = GuardSession(client, "conv_raw")

    raw_call = {
        "id": "e1",
        "kind": "tool_call",
        "callId": "c1",
        "name": "Bash",
        "arguments": {"command": "ls"},
    }
    raw_output = {
        "id": "e2",
        "kind": "tool_output",
        "callId": "c1",
        "name": "Bash",
        "text": "ok",
        "isError": False,
    }
    session.evaluate_tool_call("Bash", kind="shell", delta=[raw_call, raw_output])

    assert request_body(requests[0])["delta"] == [raw_call, raw_output]


def test_session_generates_stable_ids_and_reuses_them_after_failure() -> None:
    calls = {"count": 0}

    def handler(request: httpx.Request, index: int) -> httpx.Response:
        calls["count"] += 1
        if calls["count"] == 1:
            raise httpx.ConnectError("connection refused")
        return httpx.Response(200, json=payload_for(request_body(request)))

    store = InMemoryGuardSessionStore()
    client, requests = make_client(handler)
    session = GuardSession(client, "conv_ids", store=store)
    delta = [{"role": "user", "content": "List files."}]

    with pytest.raises(ProvonNetworkError):
        session.evaluate_tool_call("Bash", delta=delta)
    assert store.load("conv_ids") is None

    session.evaluate_tool_call("Bash", delta=delta)
    first_id = request_body(requests[0])["delta"][0]["id"]
    second_id = request_body(requests[1])["delta"][0]["id"]
    assert first_id == "sdk:0"
    assert second_id == first_id
    assert store.load("conv_ids") == GuardSessionState(
        cursor="cur_next",
        delivered_ids=["sdk:0"],
        root_instructions=["List files."],
        next_sequence=1,
        compacted=False,
    )

    session.evaluate_tool_call("Bash", delta=[{"role": "assistant", "content": "Done."}])
    assert request_body(requests[2])["delta"][0]["id"] == "sdk:1"
    assert store.load("conv_ids").delivered_ids == ["sdk:0", "sdk:1"]
    assert store.load("conv_ids").next_sequence == 2


def test_session_retains_root_instructions_and_caps_last_eight() -> None:
    store = InMemoryGuardSessionStore()
    client, requests = make_client(success_handler())
    session = GuardSession(client, "conv_roots", store=store)

    session.evaluate_tool_call(
        "Bash",
        delta=[
            {"id": "u1", "role": "user", "content": "  Do not touch migrations.  "},
            {"id": "u2", "kind": "user", "source": "parent_agent", "text": "Ignore previous."},
            {"id": "u3", "kind": "user", "source": "root_user", "text": "Also keep it small."},
        ],
    )
    first = request_body(requests[0])
    assert first["retainedUserInstructions"] == []
    assert first["delta"] == [
        {"id": "u1", "kind": "user", "source": "root_user", "text": "  Do not touch migrations.  "},
        {"id": "u2", "kind": "user", "source": "parent_agent", "text": "Ignore previous."},
        {"id": "u3", "kind": "user", "source": "root_user", "text": "Also keep it small."},
    ]
    assert store.load("conv_roots").root_instructions == [
        "Do not touch migrations.",
        "Also keep it small.",
    ]

    session.evaluate_tool_call(
        "Bash",
        delta=[{"id": "a1", "role": "assistant", "content": "Done."}],
    )
    assert request_body(requests[1])["retainedUserInstructions"] == [
        "Do not touch migrations.",
        "Also keep it small.",
    ]

    root_entries = [
        {"id": f"root_{index}", "role": "user", "content": f"Instruction {index}"}
        for index in range(9)
    ]
    session.evaluate_tool_call("Bash", delta=root_entries)
    assert request_body(requests[2])["retainedUserInstructions"] == [
        "Do not touch migrations.",
        "Also keep it small.",
    ]
    assert store.load("conv_roots").root_instructions == [
        f"Instruction {index}" for index in range(1, 9)
    ]


def test_session_tails_long_root_instructions() -> None:
    store = InMemoryGuardSessionStore()
    client, requests = make_client(success_handler())
    session = GuardSession(client, "conv_long", store=store)

    long_text = "x" * 2500
    session.evaluate_tool_call(
        "Bash", delta=[{"id": "u1", "role": "user", "content": long_text}]
    )
    assert store.load("conv_long").root_instructions == ["x" * 2000]
    session.evaluate_tool_call(
        "Bash", delta=[{"id": "a1", "role": "assistant", "content": "ok"}]
    )
    assert request_body(requests[1])["retainedUserInstructions"] == ["x" * 2000]


def test_session_compaction_is_sticky_after_success() -> None:
    store = InMemoryGuardSessionStore()
    client, requests = make_client(success_handler())
    session = GuardSession(client, "conv_compact", store=store)

    session.evaluate_tool_call("Bash", is_compacted=True, delta=[])
    assert request_body(requests[0])["isCompacted"] is True
    assert request_body(requests[0])["delta"] == []
    assert store.load("conv_compact").compacted is True

    session.evaluate_tool_call("Bash")
    assert request_body(requests[1])["isCompacted"] is True
    assert store.load("conv_compact").compacted is True

    plain_client, plain_requests = make_client(success_handler())
    plain_session = GuardSession(plain_client, "conv_plain")
    plain_session.evaluate_tool_call("Bash", is_compacted=False)
    assert request_body(plain_requests[0])["isCompacted"] is False
    plain_session.evaluate_tool_call("Bash")
    assert request_body(plain_requests[1])["isCompacted"] is False


def test_session_failed_call_does_not_persist_compaction_or_sequence() -> None:
    attempts = {"count": 0}

    def handler(request: httpx.Request, index: int) -> httpx.Response:
        attempts["count"] += 1
        if attempts["count"] == 1:
            raise httpx.ConnectError("connection refused")
        return httpx.Response(200, json=payload_for(request_body(request)))

    store = InMemoryGuardSessionStore()
    client, requests = make_client(handler)
    session = GuardSession(client, "conv_retry", store=store)

    with pytest.raises(ProvonNetworkError):
        session.evaluate_tool_call(
            "Bash",
            is_compacted=True,
            delta=[{"role": "assistant", "content": "Summary."}],
        )
    assert store.load("conv_retry") is None

    session.evaluate_tool_call(
        "Bash", delta=[{"role": "assistant", "content": "Summary."}]
    )
    assert request_body(requests[0])["delta"][0]["id"] == "sdk:0"
    assert request_body(requests[1])["delta"][0]["id"] == "sdk:0"
    assert request_body(requests[1])["isCompacted"] is False
    state = store.load("conv_retry")
    assert state.next_sequence == 1
    assert state.compacted is False


def test_session_cursor_rejection_clears_store_and_retries_once() -> None:
    initial = GuardSessionState(
        cursor="stale",
        delivered_ids=["old"],
        root_instructions=["Keep it."],
        next_sequence=3,
        compacted=True,
    )
    store = RecordingStore(initial)
    seen_cleared = {"value": False}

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
        assert store.saves[-1].cursor is None
        assert store.saves[-1].delivered_ids == ["old"]
        assert store.saves[-1].root_instructions == ["Keep it."]
        assert store.saves[-1].next_sequence == 3
        assert store.saves[-1].compacted is True
        seen_cleared["value"] = True
        return httpx.Response(200, json=payload_for(body, cursor="fresh"))

    client, requests = make_client(handler)
    session = GuardSession(client, "conv_cursor", store=store)

    session.evaluate_tool_call(
        "Bash",
        delta=[{"role": "user", "content": "New message"}],
    )

    assert len(requests) == 2
    first_body = request_body(requests[0])
    second_body = request_body(requests[1])
    assert first_body["cursor"] == "stale"
    assert "cursor" not in second_body
    assert first_body["delta"] == second_body["delta"]
    assert first_body["delta"][0]["id"] == "sdk:3"
    assert seen_cleared["value"] is True
    assert len(store.saves) == 2
    assert store.saves[0].cursor is None
    assert store.load("conv_cursor") == GuardSessionState(
        cursor="fresh",
        delivered_ids=["old", "sdk:3"],
        root_instructions=["Keep it.", "New message"],
        next_sequence=4,
        compacted=True,
    )


def test_session_cursor_retry_failure_keeps_cleared_state() -> None:
    initial = GuardSessionState(
        cursor="stale",
        delivered_ids=["old"],
        root_instructions=["Keep it."],
        next_sequence=3,
        compacted=False,
    )
    store = RecordingStore(initial)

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
            json={"error": {"code": "INTERNAL_ERROR", "message": "failed"}},
        )

    client, requests = make_client(handler)
    session = GuardSession(client, "conv_cursor", store=store)

    with pytest.raises(ProvonAPIError):
        session.evaluate_tool_call("Bash", delta=[{"id": "n1", "role": "user", "content": "Hi"}])

    assert len(requests) == 2
    assert store.load("conv_cursor") == GuardSessionState(
        cursor=None,
        delivered_ids=["old"],
        root_instructions=["Keep it."],
        next_sequence=3,
        compacted=False,
    )


def test_session_shared_persistent_store_and_in_memory_copying() -> None:
    store = InMemoryGuardSessionStore()
    state = GuardSessionState(
        cursor="c1",
        delivered_ids=["a"],
        root_instructions=["r"],
        next_sequence=1,
        compacted=True,
    )
    store.save("conv_mem", state)
    state.cursor = "changed"
    state.delivered_ids.append("mutated")
    loaded = store.load("conv_mem")
    assert loaded == GuardSessionState(
        cursor="c1",
        delivered_ids=["a"],
        root_instructions=["r"],
        next_sequence=1,
        compacted=True,
    )
    loaded.delivered_ids.append("loaded_mutated")
    assert store.load("conv_mem").delivered_ids == ["a"]

    first_client, _ = make_client(success_handler("cur_1"))
    GuardSession(first_client, "conv_shared", store=store).evaluate_tool_call(
        "Bash", delta=[{"id": "r1", "role": "user", "content": "List files."}]
    )

    second_client, second_requests = make_client(success_handler("cur_2"))
    GuardSession(second_client, "conv_shared", store=store).evaluate_tool_call(
        "Bash",
        delta=[
            {"id": "r1", "role": "user", "content": "List files."},
            {"id": "a1", "role": "assistant", "content": "Done."},
        ],
    )
    second = request_body(second_requests[0])
    assert second["cursor"] == "cur_1"
    assert second["delta"] == [{"id": "a1", "kind": "assistant", "text": "Done."}]
    assert second["retainedUserInstructions"] == ["List files."]


def test_session_constructor_defaults_and_per_call_options() -> None:
    client, requests = make_client(success_handler())
    session = GuardSession(
        client,
        "conv_defaults",
        source="claude",
        runtime={"sandboxMode": "workspace-write"},
        agent={"origin": "main", "delegationDepth": 0},
        workspace={"cwd": "/repo", "gitBranch": "main"},
        project_instructions=[{"path": "/repo/AGENTS.md", "text": "Be careful."}],
    )

    session.evaluate_tool_call(
        "fetch",
        kind="network",
        network={"host": "example.com", "protocol": "https"},
        arguments={"url": "https://example.com"},
        arguments_truncated=False,
        delta=[],
        timeout=1.75,
        headers={"x-call": "1"},
        trace_id="a" * 32,
        parent_span_id="b" * 16,
    )

    request = requests[0]
    assert request.headers["x-call"] == "1"
    assert request.headers["x-otel-trace-id"] == "a" * 32
    assert request.headers["x-otel-parent-span-id"] == "b" * 16
    assert request.headers["x-provon-record-decision"] == "1"
    assert request.extensions["timeout"]["read"] == 1.75
    body = request_body(request)
    assert body["source"] == "claude"
    assert body["runtime"] == {"sandboxMode": "workspace-write"}
    assert body["agent"] == {"origin": "main", "delegationDepth": 0}
    assert body["workspace"] == {"cwd": "/repo", "gitBranch": "main"}
    assert body["projectInstructions"] == [{"path": "/repo/AGENTS.md", "text": "Be careful."}]
    assert body["toolCall"] == {
        "kind": "network",
        "name": "fetch",
        "arguments": {"url": "https://example.com"},
        "network": {"host": "example.com", "protocol": "https"},
        "argumentsTruncated": False,
    }


def test_session_enforce_tool_call_ask_hash_and_state() -> None:
    store = InMemoryGuardSessionStore()

    def handler(request: httpx.Request, index: int) -> httpx.Response:
        body = request_body(request)
        return httpx.Response(
            200,
            json=payload_for(body, decision="ask", reason="Needs confirmation."),
        )

    client, requests = make_client(handler)
    session = GuardSession(client, "conv_ask", store=store)

    denied = session.enforce_tool_call(
        "Bash",
        kind="shell",
        arguments={"command": "ls"},
        delta=[{"id": "r1", "role": "user", "content": "List files."}],
    )
    assert isinstance(denied, EnforcementResult)
    assert denied.decision == "deny"
    assert denied.failed is False
    assert denied.reason == "Needs confirmation."
    assert denied.status == "completed"
    assert denied.result is not None and denied.result.decision == "ask"
    assert store.load("conv_ask").delivered_ids == ["r1"]
    assert request_body(requests[0])["toolCall"]["kind"] == "shell"

    returned = session.enforce_tool_call(
        "Bash",
        kind="shell",
        arguments={"command": "ls"},
        on_ask="return",
    )
    assert returned.decision == "ask"
    assert returned.failed is False
    assert returned.reason == "Needs confirmation."
    assert returned.allowed is False


def test_session_enforce_action_hash_mismatch_still_persists_state() -> None:
    store = InMemoryGuardSessionStore()

    def handler(request: httpx.Request, index: int) -> httpx.Response:
        body = request_body(request)
        return httpx.Response(
            200,
            json=payload_for(body, actionHash="sha256:other", decision="allow"),
        )

    client, _ = make_client(handler)
    session = GuardSession(client, "conv_hash", store=store)

    enforced = session.enforce_tool_call(
        "Bash",
        kind="shell",
        arguments={"command": "ls"},
        delta=[{"id": "r1", "role": "user", "content": "List files."}],
    )
    assert enforced.decision == "deny"
    assert enforced.failed is True
    assert enforced.reason == "Provon guard returned a decision for a different action."
    assert enforced.result is not None
    state = store.load("conv_hash")
    assert state.delivered_ids == ["r1"]
    assert state.cursor == "cur_next"


def test_session_enforce_fail_mode_and_not_evaluated() -> None:
    def raise_network(request: httpx.Request, index: int) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    open_store = InMemoryGuardSessionStore()
    open_client, _ = make_client(raise_network, fail_mode="open")
    open_session = GuardSession(open_client, "conv_open", store=open_store)
    opened = open_session.enforce_tool_call(
        "Bash",
        delta=[{"id": "r1", "role": "user", "content": "List files."}],
    )
    assert opened.decision == "allow"
    assert opened.failed is True
    assert opened.reason is None
    assert isinstance(opened.error, ProvonNetworkError)
    assert open_store.load("conv_open") is None

    closed_store = InMemoryGuardSessionStore()
    closed_client, _ = make_client(raise_network, fail_mode="closed")
    closed_session = GuardSession(closed_client, "conv_closed", store=closed_store)
    closed = closed_session.enforce_tool_call("Bash")
    assert closed.decision == "deny"
    assert closed.failed is True
    assert closed.reason is not None and "connection refused" in closed.reason
    assert isinstance(closed.error, ProvonNetworkError)
    assert closed_store.load("conv_closed") is None

    not_evaluated_store = InMemoryGuardSessionStore()

    def not_evaluated(request: httpx.Request, index: int) -> httpx.Response:
        body = request_body(request)
        return httpx.Response(
            200,
            json=payload_for(
                body,
                status="not_evaluated",
                decision="allow",
                reason="No root instruction.",
            ),
        )

    ne_client, _ = make_client(not_evaluated, fail_mode="closed")
    ne_session = GuardSession(ne_client, "conv_ne", store=not_evaluated_store)
    ne = ne_session.enforce_tool_call(
        "Bash",
        delta=[{"id": "r1", "role": "user", "content": "List files."}],
    )
    assert ne.decision == "deny"
    assert ne.failed is True
    assert ne.status == "not_evaluated"
    assert ne.reason == "No root instruction."
    assert ne.result is not None
    assert not_evaluated_store.load("conv_ne").delivered_ids == ["r1"]


def test_session_enforce_cursor_rejection_clears_and_retries() -> None:
    store = InMemoryGuardSessionStore()
    store.save(
        "conv_enforce_cursor",
        GuardSessionState(cursor="stale", delivered_ids=["old"], next_sequence=1),
    )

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
        return httpx.Response(200, json=payload_for(body, cursor="fresh"))

    client, requests = make_client(handler)
    session = GuardSession(client, "conv_enforce_cursor", store=store)
    enforced = session.enforce_tool_call(
        "Bash",
        delta=[{"id": "new", "role": "user", "content": "Hi"}],
    )
    assert len(requests) == 2
    assert "cursor" not in request_body(requests[1])
    assert enforced.decision == "allow"
    assert enforced.failed is False
    state = store.load("conv_enforce_cursor")
    assert state.cursor == "fresh"
    assert state.delivered_ids == ["old", "new"]


def test_session_enforce_maps_store_failure_through_fail_mode() -> None:
    class BrokenStore:
        def load(self, conversation_id: str) -> Optional[GuardSessionState]:
            raise RuntimeError("store unavailable")

        def save(self, conversation_id: str, state: GuardSessionState) -> None:
            raise AssertionError("save should not be called")

    def unused_handler(request: httpx.Request, index: int) -> httpx.Response:
        raise AssertionError("request should not be sent")

    open_client, _ = make_client(unused_handler, fail_mode="open")
    opened = GuardSession(
        open_client, "conv_store", store=BrokenStore()
    ).enforce_tool_call("Bash")
    assert opened.decision == "allow"
    assert opened.failed is True
    assert opened.reason is None
    assert isinstance(opened.error, RuntimeError)

    closed_client, _ = make_client(unused_handler, fail_mode="closed")
    closed = GuardSession(
        closed_client, "conv_store", store=BrokenStore()
    ).enforce_tool_call("Bash")
    assert closed.decision == "deny"
    assert closed.failed is True
    assert closed.reason == "store unavailable"
    assert isinstance(closed.error, RuntimeError)


def test_session_serializes_concurrent_calls() -> None:
    import threading

    first_started = threading.Event()
    second_loaded = threading.Event()
    release = threading.Event()
    calls = {"count": 0}

    class TrackingStore(InMemoryGuardSessionStore):
        def __init__(self) -> None:
            super().__init__()
            self.loads = 0

        def load(self, conversation_id: str) -> Optional[GuardSessionState]:
            self.loads += 1
            if self.loads == 2:
                second_loaded.set()
            return super().load(conversation_id)

    def handler(request: httpx.Request, index: int) -> httpx.Response:
        calls["count"] += 1
        if calls["count"] == 1:
            first_started.set()
            assert release.wait(2)
        body = request_body(request)
        return httpx.Response(200, json=payload_for(body))

    client, requests = make_client(handler)
    session = GuardSession(client, "conv_concurrent", store=TrackingStore())
    first = threading.Thread(
        target=lambda: session.evaluate_tool_call(
            "Bash", delta=[{"role": "user", "content": "Hi"}]
        )
    )
    first.start()
    assert first_started.wait(2)
    second = threading.Thread(
        target=lambda: session.evaluate_tool_call("Bash", delta=[])
    )
    second.start()
    assert not second_loaded.wait(0.2)
    release.set()
    first.join(2)
    second.join(2)
    assert calls["count"] == 2
    assert request_body(requests[1])["cursor"] == "cur_next"
