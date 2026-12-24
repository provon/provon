"""Tests for the project memory route family."""

from typing import Any, Dict

import httpx
import pytest

from provon import MemoryContext, MemorySyncEntry, ProvonError
from tests.helpers import RecordingTransport, json_response

_OMIT = object()


def memory_record(**overrides: Any) -> Dict[str, Any]:
    record: Dict[str, Any] = {
        "id": "mmem_1",
        "projectId": "proj_1",
        "ruleId": "rule_1",
        "kind": "workflow",
        "status": "active",
        "content": "Run the release steps in order.",
        "title": "Release",
        "topics": ["release"],
        "confidence": 0.9,
        "fingerprint": "fp_1",
        "citations": [{"conversationId": "conv_1"}],
        "createdAt": 1700000000000,
        "updatedAt": 1700000000001,
        "revision": 3,
    }
    for key, value in overrides.items():
        if value is _OMIT:
            record.pop(key, None)
        else:
            record[key] = value
    return record


def test_memories_context_sends_defaults_and_parses_records() -> None:
    recorder = RecordingTransport(
        lambda _: json_response(
            {"context": "framed context", "memories": [memory_record()]}
        )
    )
    client = recorder.client()
    result = client.memories.context(query="  deploy steps  ")
    request = recorder.requests[0]
    assert request.method == "GET"
    assert request.url.path == "/v1/memories/context"
    assert recorder.query(0) == {
        "layer": "recall",
        "q": "deploy steps",
        "limit": "8",
    }
    assert result.context == "framed context"
    assert len(result.memories) == 1
    assert result.memories[0].id == "mmem_1"
    assert result.memories[0].kind == "workflow"
    assert result.memories[0].title == "Release"

    client.memories.context(layer="baseline", project_id="proj 1")
    assert (
        recorder.requests[1].url.raw_path.decode("ascii").split("?")[0]
        == "/v1/projects/proj%201/memories/context"
    )
    baseline_query = recorder.query(1)
    assert baseline_query["layer"] == "baseline"
    assert "limit" not in baseline_query


def test_memories_context_empty_result_errors_and_validation() -> None:
    empty = RecordingTransport(
        lambda _: json_response({"context": None, "memories": []})
    ).client()
    result = empty.memories.context()
    assert result == MemoryContext(context=None, memories=[])

    failing = RecordingTransport(
        lambda _: json_response(
            {"error": {"code": "FORBIDDEN", "message": "missing memory:read"}}, 403
        )
    ).client()
    with pytest.raises(ProvonError) as caught:
        failing.memories.context()
    assert caught.value.code == "FORBIDDEN"
    assert caught.value.status == 403
    assert str(caught.value) == "missing memory:read"

    recorder = RecordingTransport(
        lambda _: json_response({"context": None, "memories": []})
    )
    with pytest.raises(ProvonError) as invalid:
        recorder.client().memories.context(layer="recent")
    assert invalid.value.code == "invalid_request"
    assert len(recorder.requests) == 0


def test_memories_list_and_search_map_query_params() -> None:
    recorder = RecordingTransport(
        lambda _: json_response({"memories": [memory_record(title=_OMIT)]})
    )
    client = recorder.client()
    listed = client.memories.list(
        kind="workflow",
        status="active",
        query="  release  ",
        limit=5,
        offset=10,
    )
    assert recorder.requests[0].url.path == "/v1/memories"
    assert recorder.query(0) == {
        "kind": "workflow",
        "status": "active",
        "q": "release",
        "limit": "5",
        "offset": "10",
    }
    assert listed.memories[0].title is None

    client.memories.search(kind="workflow", query="deploy", project_id="proj_1")
    assert recorder.requests[1].url.path == "/v1/projects/proj_1/memories/search"
    assert recorder.query(1) == {"kind": "workflow", "q": "deploy"}

    with pytest.raises(ProvonError) as invalid:
        client.memories.list(status="gone")
    assert invalid.value.code == "invalid_request"


def test_memories_sync_get_update_delete_routes() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/memories/sync":
            return json_response(
                {
                    "created": 1,
                    "updated": 0,
                    "upserted": 1,
                    "synced": [{"id": "mmem_1", "fingerprint": "fp_1"}],
                    "tombstonedFingerprints": [],
                    "conflictedFingerprints": [],
                }
            )
        if request.method == "DELETE":
            return json_response({"deleted": True})
        return json_response({"memory": memory_record()})

    recorder = RecordingTransport(handler)
    client = recorder.client()

    synced = client.memories.sync(
        [MemorySyncEntry(kind="workflow", content="Run the release steps in order.")]
    )
    assert synced.created == 1
    assert synced.updated == 0
    assert synced.upserted == 1
    assert synced.synced[0].id == "mmem_1"
    assert synced.synced[0].fingerprint == "fp_1"
    assert recorder.requests[0].method == "POST"
    assert recorder.requests[0].url.path == "/v1/memories/sync"
    assert recorder.body(0) == {
        "entries": [
            {"kind": "workflow", "content": "Run the release steps in order."}
        ]
    }

    fetched = client.memories.get("mmem_1", project_id="proj_1")
    assert fetched.id == "mmem_1"
    assert recorder.requests[1].method == "GET"
    assert recorder.requests[1].url.path == "/v1/projects/proj_1/memories/mmem_1"

    updated = client.memories.update(
        "mmem_1",
        content="Use pnpm release after CI is green.",
        title=None,
        status="invalid",
    )
    assert updated.id == "mmem_1"
    assert recorder.requests[2].method == "PATCH"
    assert recorder.requests[2].url.path == "/v1/memories/mmem_1"
    assert recorder.body(2) == {
        "content": "Use pnpm release after CI is green.",
        "title": None,
        "status": "invalid",
    }

    deleted = client.memories.delete("mmem_1")
    assert deleted.deleted is True
    assert recorder.requests[3].method == "DELETE"
    assert recorder.requests[3].url.path == "/v1/memories/mmem_1"

    with pytest.raises(ProvonError) as invalid:
        client.memories.sync(None)  # type: ignore[arg-type]
    assert invalid.value.code == "invalid_request"


def test_memories_strict_response_validation() -> None:
    missing_list = RecordingTransport(
        lambda _: json_response({"context": "x"})
    ).client()
    with pytest.raises(ProvonError) as caught:
        missing_list.memories.context()
    assert caught.value.code == "invalid_response"

    bad_record = RecordingTransport(
        lambda _: json_response({"memories": [memory_record(confidence="high")]})
    ).client()
    with pytest.raises(ProvonError) as bad_record_error:
        bad_record.memories.list()
    assert bad_record_error.value.code == "invalid_response"

    bad_get = RecordingTransport(
        lambda _: json_response({"memory": {"id": "mmem_1"}})
    ).client()
    with pytest.raises(ProvonError) as bad_get_error:
        bad_get.memories.get("mmem_1")
    assert bad_get_error.value.code == "invalid_response"
