"""Tests for the trace route family."""

from typing import Any, Dict

import pytest

from provon import ProvonError
from tests.helpers import RecordingTransport, json_response


def trace_summary(**overrides: Any) -> Dict[str, Any]:
    record: Dict[str, Any] = {
        "trace_id": "trace_1",
        "root_span_id": "span_root",
        "root_span_name": "root",
        "root_span_started_at": 1,
        "started_at": 1,
        "finished_at": 2,
        "duration_ms": 1,
        "span_count": 2,
        "error_span_count": 0,
        "status": "ok",
        "user_id": None,
        "user_hash": None,
        "conversation_id": "conv_1",
        "environments": ["prod"],
        "types": ["agent"],
        "models": ["gpt"],
        "providers": ["openai"],
        "agents": ["claude"],
        "workflows": ["build"],
        "guardrail_hits": {"pii": 1},
        "input_tokens": 10,
        "output_tokens": 20,
        "reasoning_output_tokens": 0,
        "cache_creation_input_tokens": 0,
        "cache_read_input_tokens": 0,
        "total_tokens": 30,
        "total_cost_usd": 0.01,
        "first_ingested_at": 1,
        "last_ingested_at": 2,
        "updated_at": 3,
        "input_preview": "hi",
        "output_preview": "hello",
    }
    record.update(overrides)
    return record


def overview_summary() -> Dict[str, Any]:
    return {
        "traceId": "trace_1",
        "rootSpanId": "span_root",
        "rootSpanName": "root",
        "startMs": 1,
        "endMs": 2,
        "durationMs": 1,
        "spanCount": 2,
        "errorSpanCount": 0,
        "totalCostUsd": None,
        "environment": "prod",
        "modelId": "gpt",
        "providerName": "openai",
        "spanType": "invoke_agent",
        "userId": None,
        "conversationId": "conv_1",
        "inputPreview": "hi",
        "outputPreview": "hello",
    }


def span_summary() -> Dict[str, Any]:
    return {
        "traceId": "trace_1",
        "spanId": "span_root",
        "parentSpanId": None,
        "name": "root",
        "kind": "INTERNAL",
        "startMs": 1,
        "endMs": 2,
        "status": "OK",
        "inputCostUsd": None,
        "outputCostUsd": None,
        "reasoningOutputCostUsd": None,
        "cacheCreationInputCostUsd": None,
        "cacheReadInputCostUsd": None,
        "totalCostUsd": None,
        "inputTokens": None,
        "outputTokens": None,
        "reasoningOutputTokens": None,
        "cacheCreationInputTokens": None,
        "cacheReadInputTokens": None,
        "environment": None,
        "modelId": None,
        "providerName": None,
        "spanType": None,
        "userId": None,
        "conversationId": None,
    }


def trace_span() -> Dict[str, Any]:
    return {
        "user_id": None,
        "conversation_id": "conv_1",
        "trace_id": "trace_1",
        "span_id": "span_root",
        "parent_span_id": None,
        "name": "root",
        "kind": "INTERNAL",
        "start_ms": 1,
        "end_ms": 2,
        "status": "OK",
        "attributes": {"gen_ai.operation.name": "invoke_agent"},
        "resource_attributes": {"service.name": "agent"},
        "scope_name": None,
        "events": [
            {"name": "ev", "time_ms": 2, "attributes": {"ok": True}},
        ],
    }


OTLP: Dict[str, Any] = {
    "resourceSpans": [
        {
            "resource": {
                "attributes": [
                    {"key": "service.name", "value": {"stringValue": "agent"}}
                ]
            },
            "scopeSpans": [
                {
                    "scope": {"name": "test"},
                    "spans": [
                        {
                            "traceId": "a" * 32,
                            "spanId": "b" * 16,
                            "name": "tool",
                            "kind": 1,
                            "startTimeUnixNano": "1700000000000000000",
                            "endTimeUnixNano": "1700000001000000000",
                            "status": {"code": 1},
                            "attributes": [],
                        }
                    ],
                }
            ],
        }
    ]
}

INGEST_RESULT = {"partialSuccess": {}, "queued": True, "jobId": "job_1"}


def test_traces_ingest_uploads_otlp_json_and_parses_response() -> None:
    recorder = RecordingTransport(lambda _: json_response(INGEST_RESULT))
    result = recorder.client().traces.ingest(OTLP)
    assert result.job_id == "job_1"
    assert result.queued is True
    assert result.partial_success == {}
    request = recorder.requests[0]
    assert request.method == "POST"
    assert str(request.url) == "https://api.provon.dev/v1/traces"
    assert request.headers["content-type"] == "application/json"
    assert "x-provon-record-decision" not in request.headers
    assert recorder.body() == OTLP

    bad = RecordingTransport(lambda _: json_response({"queued": True})).client()
    with pytest.raises(ProvonError) as caught:
        bad.traces.ingest(OTLP)
    assert caught.value.code == "invalid_response"


def test_traces_ingest_bytes_passes_encoding_headers() -> None:
    recorder = RecordingTransport(lambda _: json_response(INGEST_RESULT))
    body = b"\x01\x02\x03"
    result = recorder.client().traces.ingest_bytes(
        body,
        content_type="application/x-protobuf",
        content_encoding="gzip",
        headers={"x-extra": "1"},
    )
    assert result.job_id == "job_1"
    request = recorder.requests[0]
    assert request.headers["content-type"] == "application/x-protobuf"
    assert request.headers["content-encoding"] == "gzip"
    assert request.headers["x-extra"] == "1"
    assert request.content == body

    with pytest.raises(ProvonError) as invalid:
        recorder.client().traces.ingest_bytes(body, content_type="text/plain")
    assert invalid.value.code == "invalid_request"


def test_traces_list_maps_query_params_and_parses_summaries() -> None:
    recorder = RecordingTransport(
        lambda _: json_response(
            {
                "traces": [trace_summary()],
                "pagination": {"limit": 20, "nextCursor": "next"},
            }
        )
    )
    client = recorder.client()
    result = client.traces.list(
        query="checkout",
        search_type=["span-name", "content"],
        level=["error", "unknown"],
        issue="errors",
        limit=20,
        cursor="cursor_1",
        filter="encoded",
        range="6h",
    )
    assert recorder.requests[0].url.path == "/v1/traces"
    assert recorder.query(0) == {
        "query": "checkout",
        "searchType": "span-name,content",
        "level": "error,unknown",
        "issue": "errors",
        "limit": "20",
        "cursor": "cursor_1",
        "filter": "encoded",
        "range": "6h",
    }
    assert result.pagination.limit == 20
    assert result.pagination.next_cursor == "next"
    summary = result.traces[0]
    assert summary.trace_id == "trace_1"
    assert summary.guardrail_hits == {"pii": 1}
    assert summary.input_preview == "hi"

    client.traces.list(project_id="proj_1")
    assert recorder.requests[1].url.path == "/v1/projects/proj_1/traces"

    for kwargs in (
        {"search_type": ["bogus"]},
        {"limit": 501},
        {"issue": "other"},
    ):
        with pytest.raises(ProvonError) as invalid:
            client.traces.list(**kwargs)  # type: ignore[arg-type]
        assert invalid.value.code == "invalid_request"

    missing = RecordingTransport(
        lambda _: json_response({"traces": [trace_summary()]})
    ).client()
    with pytest.raises(ProvonError) as caught:
        missing.traces.list()
    assert caught.value.code == "invalid_response"


def test_traces_get_returns_overview() -> None:
    recorder = RecordingTransport(
        lambda _: json_response(
            {
                "summary": overview_summary(),
                "spanSummaries": [span_summary()],
                "spanLimit": 50,
                "nextSpanCursor": None,
                "hasMoreSpans": False,
                "totalSpanCount": 1,
            }
        )
    )
    overview = recorder.client().traces.get(
        "trace_1", limit=50, cursor="span_cursor", project_id="proj_1"
    )
    request = recorder.requests[0]
    assert request.url.path == "/v1/projects/proj_1/traces/trace_1"
    assert recorder.query(0) == {"limit": "50", "cursor": "span_cursor"}
    assert overview.summary.trace_id == "trace_1"
    assert overview.span_summaries[0].span_id == "span_root"
    assert overview.span_summaries[0].kind == "INTERNAL"
    assert overview.total_span_count == 1
    assert overview.has_more_spans is False


def test_traces_get_maps_missing_trace_to_404_and_rejects_null_summary() -> None:
    missing = RecordingTransport(
        lambda _: json_response(
            {"error": {"code": "TRACE_NOT_FOUND", "message": "Trace not found"}}, 404
        )
    ).client()
    with pytest.raises(ProvonError) as caught:
        missing.traces.get("trace_missing")
    assert caught.value.code == "TRACE_NOT_FOUND"
    assert caught.value.status == 404
    assert str(caught.value) == "Trace not found"

    invalid = RecordingTransport(
        lambda _: json_response({"summary": None, "spanSummaries": []})
    ).client()
    with pytest.raises(ProvonError) as invalid_caught:
        invalid.traces.get("trace_1")
    assert invalid_caught.value.code == "invalid_response"


def test_traces_spans_parses_normalized_span_and_pagination() -> None:
    recorder = RecordingTransport(
        lambda _: json_response(
            {
                "spans": [trace_span()],
                "pagination": {"limit": 100, "nextCursor": None},
            }
        )
    )
    result = recorder.client().traces.spans("trace_1", limit=100)
    request = recorder.requests[0]
    assert request.url.path == "/v1/traces/trace_1/spans"
    assert recorder.query(0) == {"limit": "100"}
    assert len(result.spans) == 1
    span = result.spans[0]
    assert span.trace_id == "trace_1"
    assert span.attributes == {"gen_ai.operation.name": "invoke_agent"}
    assert span.events[0].name == "ev"
    assert span.events[0].attributes == {"ok": True}
    assert result.pagination.limit == 100
    assert result.pagination.next_cursor is None

    malformed = RecordingTransport(
        lambda _: json_response(
            {
                "spans": [{"trace_id": "trace_1"}],
                "pagination": {"limit": 100, "nextCursor": None},
            }
        )
    ).client()
    with pytest.raises(ProvonError) as caught:
        malformed.traces.spans("trace_1")
    assert caught.value.code == "invalid_response"
