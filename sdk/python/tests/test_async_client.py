"""Tests for the asynchronous Python SDK client and session."""

import asyncio
import json
from typing import Any, Dict, List

import httpx

from provon import (
    AsyncGuardSession,
    AsyncProvon,
    GuardSessionState,
    InMemoryGuardSessionStore,
    action_hash,
)

API_KEY = "pvk_test_secret_key"
GUARD_URL = "https://api.provon.dev/v1/guard"


def allow_payload(action: Dict[str, Any], **overrides: Any) -> Dict[str, Any]:
    payload: Dict[str, Any] = {
        "evaluationId": "rev_1",
        "status": "completed",
        "cursor": "cur_next",
        "decision": "allow",
        "mode": "enforce",
        "callId": "call_1",
        "actionHash": action_hash(
            str(action.get("kind", "native_tool")),
            str(action.get("name", "")),
            action.get("arguments"),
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


class Recorder:
    def __init__(self, responses: List[httpx.Response]) -> None:
        self.requests: List[httpx.Request] = []
        self._responses = list(responses)

    async def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self._responses.pop(0) if self._responses else httpx.Response(500)

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handler)

    def body(self, index: int) -> Dict[str, Any]:
        return json.loads(self.requests[index].content.decode("utf-8"))


def test_async_evaluate_tool_call_maps_fields_and_headers() -> None:
    async def run() -> None:
        action = {
            "kind": "network",
            "name": "fetch",
            "network": {"host": "example.com", "protocol": "https"},
        }
        recorder = Recorder([httpx.Response(200, json=allow_payload(action))])
        async with AsyncProvon(
            API_KEY, transport=recorder.transport(), headers={"x-static": "yes"}
        ) as client:
            result = await client.evaluate_tool_call(
                name="fetch",
                conversation_id="conv_1",
                kind="network",
                network={"host": "example.com", "protocol": "https"},
                arguments={"url": "https://example.com"},
                delta=[{"id": "m1", "role": "user", "content": "Fetch it."}],
                trace_id="a" * 32,
                parent_span_id="b" * 16,
                headers={"x-call": "1"},
            )

        assert result.allowed is True
        request = recorder.requests[0]
        assert str(request.url) == GUARD_URL
        assert request.headers["x-static"] == "yes"
        assert request.headers["x-call"] == "1"
        assert request.headers["x-otel-trace-id"] == "a" * 32
        assert request.headers["x-otel-parent-span-id"] == "b" * 16
        assert request.headers["x-provon-record-decision"] == "1"
        body = recorder.body(0)
        assert body["toolCall"] == {
            "kind": "network",
            "name": "fetch",
            "arguments": {"url": "https://example.com"},
            "network": {"host": "example.com", "protocol": "https"},
        }
        assert body["delta"] == [
            {"id": "m1", "kind": "user", "source": "root_user", "text": "Fetch it."}
        ]

    asyncio.run(run())


def test_async_enforce_handles_transport_failure_and_ask_policy() -> None:
    async def run() -> None:
        async def fail(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("connection refused", request=request)

        open_client = AsyncProvon(API_KEY, transport=httpx.MockTransport(fail))
        open_result = await open_client.enforce_tool_call(name="Bash", conversation_id="conv_1")
        await open_client.aclose()
        assert open_result.decision == "allow"
        assert open_result.allowed is True
        assert open_result.failed is True

        closed_client = AsyncProvon(
            API_KEY, fail_mode="closed", transport=httpx.MockTransport(fail)
        )
        closed_result = await closed_client.enforce_tool_call(name="Bash", conversation_id="conv_1")
        await closed_client.aclose()
        assert closed_result.decision == "deny"
        assert closed_result.failed is True

        action = {"kind": "native_tool", "name": "Bash", "arguments": {}}
        recorder = Recorder(
            [
                httpx.Response(
                    200,
                    json=allow_payload(action, decision="ask", reason="Needs confirmation."),
                ),
                httpx.Response(
                    200,
                    json=allow_payload(action, decision="ask", reason="Needs confirmation."),
                ),
            ]
        )
        ask_client = AsyncProvon(API_KEY, transport=recorder.transport())
        denied = await ask_client.enforce_tool_call(name="Bash", conversation_id="conv_2")
        returned = await ask_client.enforce_tool_call(
            name="Bash", conversation_id="conv_2", on_ask="return"
        )
        await ask_client.aclose()
        assert denied.decision == "deny"
        assert denied.reason == "Needs confirmation."
        assert returned.decision == "ask"
        assert returned.allowed is False

    asyncio.run(run())


def test_async_enforce_denies_action_hash_mismatch() -> None:
    async def run() -> None:
        recorder = Recorder(
            [
                httpx.Response(
                    200,
                    json={
                        **allow_payload({"kind": "native_tool", "name": "Bash"}),
                        "actionHash": "sha256:other",
                    },
                )
            ]
        )
        async with AsyncProvon(API_KEY, transport=recorder.transport()) as client:
            result = await client.enforce_tool_call(name="Bash", conversation_id="conv_1")
        assert result.decision == "deny"
        assert result.failed is True
        assert "different action" in (result.reason or "")

    asyncio.run(run())


def test_async_memory_context_and_best_effort() -> None:
    async def run() -> None:
        recorder = Recorder(
            [
                httpx.Response(
                    200,
                    json={"context": "Remember this", "memories": [{"id": "m1"}]},
                ),
                httpx.Response(503, text="unavailable"),
            ]
        )
        client = AsyncProvon(API_KEY, transport=recorder.transport())
        context = await client.memory_context(query="deploy")
        missing = await client.memory_context(layer="baseline")
        await client.aclose()

        assert context is not None
        assert context.context == "Remember this"
        assert context.memories == [{"id": "m1"}]
        assert missing is None
        assert str(recorder.requests[0].url) == (
            "https://api.provon.dev/v1/memories/context?layer=recall&q=deploy&limit=8"
        )
        assert str(recorder.requests[1].url) == (
            "https://api.provon.dev/v1/memories/context?layer=baseline"
        )

    asyncio.run(run())


def test_async_guard_session_persists_state_and_filters_delta() -> None:
    async def run() -> None:
        action = {"kind": "shell", "name": "Bash", "arguments": {"command": "ls"}}
        recorder = Recorder(
            [
                httpx.Response(200, json=allow_payload(action, cursor="cur_1")),
                httpx.Response(200, json=allow_payload(action, cursor="cur_2")),
            ]
        )
        store = InMemoryGuardSessionStore()
        client = AsyncProvon(API_KEY, transport=recorder.transport())
        session = AsyncGuardSession(client, "conv_async", store=store)

        await session.evaluate_tool_call(
            name="Bash",
            kind="shell",
            arguments={"command": "ls"},
            delta=[
                {"id": "r1", "role": "user", "content": "List files."},
                {"id": "a1", "role": "assistant", "content": "Checking."},
            ],
        )
        await session.enforce_tool_call(
            name="Bash",
            kind="shell",
            arguments={"command": "ls"},
            delta=[
                {"id": "r1", "role": "user", "content": "List files."},
                {"id": "a2", "role": "assistant", "content": "Done."},
            ],
        )
        await client.aclose()

        first = recorder.body(0)
        second = recorder.body(1)
        assert first["delta"] == [
            {"id": "r1", "kind": "user", "source": "root_user", "text": "List files."},
            {"id": "a1", "kind": "assistant", "text": "Checking."},
        ]
        assert "cursor" not in first
        assert second["cursor"] == "cur_1"
        assert second["delta"] == [{"id": "a2", "kind": "assistant", "text": "Done."}]
        assert second["retainedUserInstructions"] == ["List files."]
        state = store.load("conv_async")
        assert state == GuardSessionState(
            cursor="cur_2",
            delivered_ids=["r1", "a1", "a2"],
            root_instructions=["List files."],
            next_sequence=0,
            compacted=False,
        )

    asyncio.run(run())
