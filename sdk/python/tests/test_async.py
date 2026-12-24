"""Tests for AsyncProvon, AsyncGuardSession, and async namespaces."""

import asyncio
from typing import Any, Dict, Optional

import pytest

from provon import (
    AsyncProvon,
    GuardRequest,
    GuardSessionRecord,
    GuardSessionState,
    ProvonError,
    SessionRequest,
    ToolCall,
    user_message,
)
from tests.helpers import (
    RecordingTransport,
    action_hash_for_request,
    evaluation_fixture,
    json_response,
    signed_guard_handler,
)


def async_run(coroutine_factory: Any) -> Any:
    return asyncio.run(coroutine_factory())


def test_async_guard_decide_and_envelope() -> None:
    recorder = RecordingTransport(signed_guard_handler())
    client = recorder.async_client()

    async def scenario() -> None:
        verdict = await client.guard.decide(
            GuardRequest(
                conversation_id="conv_1",
                tool_call=ToolCall(
                    kind="shell",
                    name="Bash",
                    arguments={"command": "npm test"},
                ),
                delta=[user_message("Run tests", id="m1")],
            )
        )
        assert verdict.decision == "allow"
        assert verdict.allowed is True
        envelope = {
            "conversationId": "conv_env",
            "toolCall": {
                "kind": "shell",
                "name": "Bash",
                "arguments": {"command": "npm test"},
            },
        }
        envelope_verdict = await client.guard.decide_envelope(envelope)
        assert envelope_verdict.decision == "allow"
        await client.aclose()

    async_run(scenario)
    assert recorder.requests[0].headers["x-provon-record-decision"] == "1"
    assert recorder.body(0)["delta"] == [
        {"kind": "user", "source": "root_user", "text": "Run tests", "id": "m1"}
    ]
    assert recorder.body(1) == {
        "conversationId": "conv_env",
        "toolCall": {
            "kind": "shell",
            "name": "Bash",
            "arguments": {"command": "npm test"},
        },
    }


def test_async_guard_failure_handling_and_timeout_mapping() -> None:
    def api_failure(_: Any) -> Any:
        return json_response(
            {"error": {"code": "SETTINGS_UNAVAILABLE", "message": "settings down"}}, 503
        )

    recorder = RecordingTransport(api_failure)
    open_client = recorder.async_client(failure_handling="open")

    async def scenario() -> None:
        verdict = await open_client.guard.decide(
            GuardRequest(
                conversation_id="conv_1",
                tool_call=ToolCall(kind="shell", name="Bash"),
            )
        )
        assert verdict.decision == "allow"
        assert verdict.allowed is True
        assert verdict.failed is True
        assert verdict.error is not None
        assert verdict.error.code == "SETTINGS_UNAVAILABLE"
        assert verdict.error.status == 503
        await open_client.aclose()

    async_run(scenario)

    throwing = RecordingTransport(api_failure).async_client()

    async def failing_scenario() -> None:
        with pytest.raises(ProvonError) as caught:
            await throwing.guard.decide(
                GuardRequest(
                    conversation_id="conv_1",
                    tool_call=ToolCall(kind="shell", name="Bash"),
                )
            )
        assert caught.value.code == "SETTINGS_UNAVAILABLE"
        await throwing.aclose()

    async_run(failing_scenario)


class AsyncStore:
    def __init__(self) -> None:
        self.records: Dict[str, GuardSessionRecord] = {}

    async def load(self, conversation_id: str) -> Optional[GuardSessionRecord]:
        record = self.records.get(conversation_id)
        if record is None:
            return None
        return GuardSessionRecord(
            revision=record.revision,
            state=GuardSessionState(
                schema_version=record.state.schema_version,
                cursor=record.state.cursor,
                delivered_ids=list(record.state.delivered_ids),
                retained_instructions=list(record.state.retained_instructions),
                next_sequence=record.state.next_sequence,
                compacted=record.state.compacted,
            ),
        )

    async def save(
        self,
        conversation_id: str,
        state: GuardSessionState,
        expected_revision: Optional[int],
    ) -> bool:
        current = self.records.get(conversation_id)
        if expected_revision is None:
            if current is not None:
                return False
            self.records[conversation_id] = GuardSessionRecord(revision=1, state=state)
            return True
        if current is None or current.revision != expected_revision:
            return False
        self.records[conversation_id] = GuardSessionRecord(
            revision=expected_revision + 1, state=state
        )
        return True


def test_async_guard_session_updates_async_store() -> None:
    recorder = RecordingTransport(
        lambda request: json_response(
            evaluation_fixture(action_hash_for_request(request), cursor="cur_1")
        )
    )
    store = AsyncStore()

    async def scenario() -> None:
        async with recorder.async_client() as client:
            session = client.guard.session(conversation_id="conv_1", store=store)
            verdict = await session.decide(
                SessionRequest(
                    tool_call=ToolCall(
                        kind="shell",
                        name="Bash",
                        arguments={"command": "npm test"},
                    ),
                    delta=[user_message("hi", id="m1")],
                )
            )
            assert verdict.decision == "allow"

    async_run(scenario)
    body = recorder.body(0)
    assert body["delta"] == [
        {"kind": "user", "source": "root_user", "text": "hi", "id": "m1"}
    ]
    record = store.records["conv_1"]
    assert record.revision == 1
    assert record.state.cursor == "cur_1"
    assert record.state.delivered_ids == ["m1"]


def test_async_memories_and_traces() -> None:
    def handler(request: Any) -> Any:
        if request.url.path == "/v1/memories/context":
            return json_response({"context": "framed", "memories": []})
        if request.url.path == "/v1/traces":
            return json_response(
                {
                    "traces": [],
                    "pagination": {"limit": 20, "nextCursor": None},
                }
            )
        return json_response({})

    recorder = RecordingTransport(handler)

    async def scenario() -> None:
        async with recorder.async_client() as client:
            context = await client.memories.context(query="deploy")
            assert context.context == "framed"
            traces = await client.traces.list(limit=20)
            assert traces.traces == []
            assert traces.pagination.limit == 20

    async_run(scenario)
    assert recorder.query(0)["q"] == "deploy"
    assert recorder.query(1) == {"limit": "20"}
