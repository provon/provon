"""Trace route family (/v1/traces...)."""

from collections.abc import Mapping, Sequence
from typing import Any, Dict, List, Optional, Tuple

from .errors import ProvonError
from .http import AsyncHttpTransport, HttpTransport, encode_path_segment
from .json import normalize_json
from .parse import (
    expect_number,
    expect_record,
    optional_bool,
    optional_number,
    parse_pagination,
    require_array,
    require_bool,
    require_enum,
    require_field,
    require_nullable_number,
    require_nullable_string,
    require_number,
    require_string,
    require_string_array,
)
from .types import (
    TraceIngestResult,
    TraceList,
    TraceOverview,
    TraceOverviewSummary,
    TracePagination,
    TraceSpan,
    TraceSpanEvent,
    TraceSpanList,
    TraceSpanSummary,
    TraceSummary,
)

SPAN_KINDS = ("INTERNAL", "SERVER", "CLIENT", "PRODUCER", "CONSUMER")
SPAN_STATUSES = ("UNSET", "OK", "ERROR")
TRACE_SEARCH_TYPES = (
    "trace-id",
    "span-id",
    "user-id",
    "conversation-id",
    "span-name",
    "operation-name",
    "content",
    "input",
    "output",
)
TRACE_LEVELS = ("ok", "error", "unknown")


def _invalid_request(message: str) -> ProvonError:
    return ProvonError(message, code="invalid_request")


def _validate_project_id(project_id: Optional[str]) -> Optional[str]:
    if project_id is None:
        return None
    if not isinstance(project_id, str) or project_id == "":
        raise _invalid_request("project_id must be a non-empty string.")
    return project_id


def _traces_path(project_id: Optional[str], suffix: str) -> str:
    if project_id is not None:
        return f"/v1/projects/{encode_path_segment(project_id)}/traces{suffix}"
    return f"/v1/traces{suffix}"


def _require_path_param(value: Any, name: str) -> str:
    if not isinstance(value, str) or value == "":
        raise _invalid_request(f"{name} must be a non-empty string.")
    return value


def _optional_input_string(value: Any, name: str) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str):
        raise _invalid_request(f"{name} must be a string.")
    return value


def _validate_limit(limit: Any) -> Optional[int]:
    if limit is None:
        return None
    if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1 or limit > 500:
        raise _invalid_request("limit must be an integer between 1 and 500.")
    return limit


def _join_enum_param(value: Any, allowed: Sequence[str], name: str) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, str):
        values = [value]
    elif isinstance(value, (bytes, Mapping)) or not isinstance(value, Sequence):
        raise _invalid_request(f"{name} must contain: {', '.join(allowed)}.")
    else:
        values = list(value)
    for item in values:
        if not isinstance(item, str) or item not in allowed:
            raise _invalid_request(f"{name} must contain: {', '.join(allowed)}.")
    if not values:
        return None
    return ",".join(str(item) for item in values)


def _parse_ingest_result(payload: Any) -> TraceIngestResult:
    record = expect_record(payload, "response")
    partial = expect_record(
        require_field(record, "partialSuccess", "response"), "response.partialSuccess"
    )
    return TraceIngestResult(
        partial_success=dict(partial),
        queued=require_bool(record, "queued", "response"),
        job_id=require_string(record, "jobId", "response"),
    )


def _parse_trace_summary(value: Any, path: str) -> TraceSummary:
    record = expect_record(value, path)
    hits_record = expect_record(
        require_field(record, "guardrail_hits", path), f"{path}.guardrail_hits"
    )
    guardrail_hits: Dict[str, Any] = {}
    for key, item in hits_record.items():
        guardrail_hits[key] = expect_number(item, f"{path}.guardrail_hits.{key}")
    return TraceSummary(
        trace_id=require_string(record, "trace_id", path),
        root_span_id=require_nullable_string(record, "root_span_id", path),
        root_span_name=require_string(record, "root_span_name", path),
        root_span_started_at=require_nullable_number(record, "root_span_started_at", path),
        started_at=require_number(record, "started_at", path),
        finished_at=require_nullable_number(record, "finished_at", path),
        duration_ms=require_nullable_number(record, "duration_ms", path),
        span_count=require_number(record, "span_count", path),
        error_span_count=require_number(record, "error_span_count", path),
        status=require_string(record, "status", path),
        user_id=require_nullable_string(record, "user_id", path),
        user_hash=require_nullable_string(record, "user_hash", path),
        conversation_id=require_nullable_string(record, "conversation_id", path),
        environments=require_string_array(record, "environments", path),
        types=require_string_array(record, "types", path),
        models=require_string_array(record, "models", path),
        providers=require_string_array(record, "providers", path),
        agents=require_string_array(record, "agents", path),
        workflows=require_string_array(record, "workflows", path),
        guardrail_hits=guardrail_hits,
        input_tokens=require_number(record, "input_tokens", path),
        output_tokens=require_number(record, "output_tokens", path),
        reasoning_output_tokens=require_number(record, "reasoning_output_tokens", path),
        cache_creation_input_tokens=require_number(
            record, "cache_creation_input_tokens", path
        ),
        cache_read_input_tokens=require_number(record, "cache_read_input_tokens", path),
        total_tokens=require_number(record, "total_tokens", path),
        total_cost_usd=require_number(record, "total_cost_usd", path),
        first_ingested_at=require_number(record, "first_ingested_at", path),
        last_ingested_at=require_number(record, "last_ingested_at", path),
        updated_at=require_number(record, "updated_at", path),
        input_preview=require_nullable_string(record, "input_preview", path),
        output_preview=require_nullable_string(record, "output_preview", path),
    )


def _parse_pagination_value(value: Any, path: str) -> TracePagination:
    limit, next_cursor = parse_pagination(value, path)
    return TracePagination(limit=limit, next_cursor=next_cursor)


def _parse_trace_list(payload: Any) -> TraceList:
    record = expect_record(payload, "response")
    trace_items = require_array(record, "traces", "response")
    traces = [
        _parse_trace_summary(item, f"response.traces[{index}]")
        for index, item in enumerate(trace_items)
    ]
    pagination_value = require_field(record, "pagination", "response")
    return TraceList(
        traces=traces,
        pagination=_parse_pagination_value(pagination_value, "response.pagination"),
    )


def _parse_overview_summary(value: Any, path: str) -> TraceOverviewSummary:
    record = expect_record(value, path)
    return TraceOverviewSummary(
        trace_id=require_string(record, "traceId", path),
        root_span_id=require_nullable_string(record, "rootSpanId", path),
        root_span_name=require_nullable_string(record, "rootSpanName", path),
        start_ms=require_number(record, "startMs", path),
        end_ms=require_number(record, "endMs", path),
        duration_ms=require_number(record, "durationMs", path),
        span_count=require_number(record, "spanCount", path),
        error_span_count=require_number(record, "errorSpanCount", path),
        total_cost_usd=require_nullable_number(record, "totalCostUsd", path),
        environment=require_nullable_string(record, "environment", path),
        model_id=require_nullable_string(record, "modelId", path),
        provider_name=require_nullable_string(record, "providerName", path),
        span_type=require_nullable_string(record, "spanType", path),
        user_id=require_nullable_string(record, "userId", path),
        conversation_id=require_nullable_string(record, "conversationId", path),
        input_preview=require_nullable_string(record, "inputPreview", path),
        output_preview=require_nullable_string(record, "outputPreview", path),
    )


def _parse_span_summary(value: Any, path: str) -> TraceSpanSummary:
    record = expect_record(value, path)
    return TraceSpanSummary(
        trace_id=require_string(record, "traceId", path),
        span_id=require_string(record, "spanId", path),
        parent_span_id=require_nullable_string(record, "parentSpanId", path),
        name=require_string(record, "name", path),
        kind=require_enum(record, "kind", path, SPAN_KINDS),
        start_ms=require_number(record, "startMs", path),
        end_ms=require_number(record, "endMs", path),
        status=require_enum(record, "status", path, SPAN_STATUSES),
        input_cost_usd=require_nullable_number(record, "inputCostUsd", path),
        output_cost_usd=require_nullable_number(record, "outputCostUsd", path),
        reasoning_output_cost_usd=require_nullable_number(
            record, "reasoningOutputCostUsd", path
        ),
        cache_creation_input_cost_usd=require_nullable_number(
            record, "cacheCreationInputCostUsd", path
        ),
        cache_read_input_cost_usd=require_nullable_number(
            record, "cacheReadInputCostUsd", path
        ),
        total_cost_usd=require_nullable_number(record, "totalCostUsd", path),
        input_tokens=require_nullable_number(record, "inputTokens", path),
        output_tokens=require_nullable_number(record, "outputTokens", path),
        reasoning_output_tokens=require_nullable_number(
            record, "reasoningOutputTokens", path
        ),
        cache_creation_input_tokens=require_nullable_number(
            record, "cacheCreationInputTokens", path
        ),
        cache_read_input_tokens=require_nullable_number(record, "cacheReadInputTokens", path),
        environment=require_nullable_string(record, "environment", path),
        model_id=require_nullable_string(record, "modelId", path),
        provider_name=require_nullable_string(record, "providerName", path),
        span_type=require_nullable_string(record, "spanType", path),
        user_id=require_nullable_string(record, "userId", path),
        conversation_id=require_nullable_string(record, "conversationId", path),
    )


def _parse_trace_overview(payload: Any) -> TraceOverview:
    record = expect_record(payload, "response")
    summary = _parse_overview_summary(
        require_field(record, "summary", "response"), "response.summary"
    )
    span_summary_items = require_array(record, "spanSummaries", "response")
    span_summaries = [
        _parse_span_summary(item, f"response.spanSummaries[{index}]")
        for index, item in enumerate(span_summary_items)
    ]
    overview = TraceOverview(summary=summary, span_summaries=span_summaries)
    if "spanLimit" in record:
        span_limit = record["spanLimit"]
        overview.span_limit = (
            None
            if span_limit is None
            else require_number(record, "spanLimit", "response")
        )
    if "nextSpanCursor" in record:
        cursor_value = record["nextSpanCursor"]
        overview.next_span_cursor = (
            None
            if cursor_value is None
            else require_string(record, "nextSpanCursor", "response")
        )
    overview.has_more_spans = optional_bool(record, "hasMoreSpans", "response")
    overview.total_span_count = optional_number(record, "totalSpanCount", "response")
    return overview


def _parse_span_event(value: Any, path: str) -> TraceSpanEvent:
    record = expect_record(value, path)
    attributes = expect_record(require_field(record, "attributes", path), f"{path}.attributes")
    return TraceSpanEvent(
        name=require_string(record, "name", path),
        time_ms=require_number(record, "time_ms", path),
        attributes=dict(attributes),
    )


def _parse_trace_span(value: Any, path: str) -> TraceSpan:
    record = expect_record(value, path)
    attributes = expect_record(require_field(record, "attributes", path), f"{path}.attributes")
    resource_attributes = expect_record(
        require_field(record, "resource_attributes", path),
        f"{path}.resource_attributes",
    )
    event_items = require_array(record, "events", path)
    events = [
        _parse_span_event(item, f"{path}.events[{index}]")
        for index, item in enumerate(event_items)
    ]
    span = TraceSpan(
        user_id=require_nullable_string(record, "user_id", path),
        conversation_id=require_nullable_string(record, "conversation_id", path),
        trace_id=require_string(record, "trace_id", path),
        span_id=require_string(record, "span_id", path),
        parent_span_id=require_nullable_string(record, "parent_span_id", path),
        name=require_string(record, "name", path),
        kind=require_enum(record, "kind", path, SPAN_KINDS),
        start_ms=require_number(record, "start_ms", path),
        end_ms=require_number(record, "end_ms", path),
        status=require_enum(record, "status", path, SPAN_STATUSES),
        attributes=dict(attributes),
        resource_attributes=dict(resource_attributes),
        scope_name=require_nullable_string(record, "scope_name", path),
        events=events,
    )
    if "user" in record:
        span.user = record["user"]
    if "gen_ai" in record:
        span.gen_ai = record["gen_ai"]
    return span


def _parse_span_list(payload: Any) -> TraceSpanList:
    record = expect_record(payload, "response")
    span_items = require_array(record, "spans", "response")
    spans = [
        _parse_trace_span(item, f"response.spans[{index}]")
        for index, item in enumerate(span_items)
    ]
    pagination_value = require_field(record, "pagination", "response")
    return TraceSpanList(
        spans=spans,
        pagination=_parse_pagination_value(pagination_value, "response.pagination"),
    )


def _prepare_ingest(export: Any) -> Dict[str, Any]:
    normalized = normalize_json(export, "OTLP trace export")
    if not isinstance(normalized, Mapping) or not isinstance(
        normalized.get("resourceSpans"), list
    ):
        raise _invalid_request("resourceSpans must be an array.")
    return dict(normalized)


def _validate_ingest_bytes(body: Any, content_type: Any, content_encoding: Any) -> bytes:
    if not isinstance(body, (bytes, bytearray, memoryview)):
        raise _invalid_request("body must be bytes.")
    if content_type not in ("application/json", "application/x-protobuf"):
        raise _invalid_request(
            "contentType must be 'application/json' or 'application/x-protobuf'."
        )
    if content_encoding not in ("identity", "gzip", "deflate"):
        raise _invalid_request("contentEncoding must be 'identity', 'gzip' or 'deflate'.")
    return bytes(body)


def _list_query(
    *,
    query: Any,
    search_type: Any,
    level: Any,
    issue: Any,
    limit: Any,
    cursor: Any,
    filter_value: Any,
    range_value: Any,
) -> Dict[str, Any]:
    if issue is not None and issue not in ("errors", "guardrails"):
        raise _invalid_request("issue must be 'errors' or 'guardrails'.")
    return {
        "limit": _validate_limit(limit),
        "cursor": _optional_input_string(cursor, "cursor"),
        "query": _optional_input_string(query, "query"),
        "searchType": _join_enum_param(search_type, TRACE_SEARCH_TYPES, "searchType"),
        "level": _join_enum_param(level, TRACE_LEVELS, "level"),
        "issue": issue,
        "filter": _optional_input_string(filter_value, "filter"),
        "range": _optional_input_string(range_value, "range"),
    }


def _get_query(*, limit: Any, cursor: Any) -> Dict[str, Any]:
    return {
        "limit": _validate_limit(limit),
        "cursor": _optional_input_string(cursor, "cursor"),
    }


class TracesAPI:
    """Synchronous trace routes."""

    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    def ingest(
        self,
        export: Mapping[str, Any],
        *,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
    ) -> TraceIngestResult:
        body = _prepare_ingest(export)
        response = self._transport.request_json(
            method="POST",
            path="/v1/traces",
            json_body=body,
            headers=headers,
            timeout=timeout,
        )
        return _parse_ingest_result(response)

    def ingest_bytes(
        self,
        body: Any,
        *,
        content_type: str,
        content_encoding: str = "identity",
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
    ) -> TraceIngestResult:
        payload = _validate_ingest_bytes(body, content_type, content_encoding)
        response = self._transport.request_json(
            method="POST",
            path="/v1/traces",
            bytes_body=payload,
            content_type=content_type,
            content_encoding=content_encoding,
            headers=headers,
            timeout=timeout,
        )
        return _parse_ingest_result(response)

    def list(
        self,
        *,
        query: Optional[str] = None,
        search_type: Any = None,
        level: Any = None,
        issue: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        filter: Optional[str] = None,
        range: Optional[str] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> TraceList:
        resolved_project_id = _validate_project_id(project_id)
        params = _list_query(
            query=query,
            search_type=search_type,
            level=level,
            issue=issue,
            limit=limit,
            cursor=cursor,
            filter_value=filter,
            range_value=range,
        )
        response = self._transport.request_json(
            method="GET",
            path=_traces_path(resolved_project_id, ""),
            query=params,
            headers=headers,
            timeout=timeout,
        )
        return _parse_trace_list(response)

    def get(
        self,
        trace_id: str,
        *,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> TraceOverview:
        resolved_project_id = _validate_project_id(project_id)
        parsed_id = _require_path_param(trace_id, "traceId")
        params = _get_query(limit=limit, cursor=cursor)
        response = self._transport.request_json(
            method="GET",
            path=_traces_path(resolved_project_id, f"/{encode_path_segment(parsed_id)}"),
            query=params,
            headers=headers,
            timeout=timeout,
        )
        return _parse_trace_overview(response)

    def spans(
        self,
        trace_id: str,
        *,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> TraceSpanList:
        resolved_project_id = _validate_project_id(project_id)
        parsed_id = _require_path_param(trace_id, "traceId")
        params = _get_query(limit=limit, cursor=cursor)
        response = self._transport.request_json(
            method="GET",
            path=_traces_path(
                resolved_project_id, f"/{encode_path_segment(parsed_id)}/spans"
            ),
            query=params,
            headers=headers,
            timeout=timeout,
        )
        return _parse_span_list(response)


class AsyncTracesAPI:
    """Asynchronous trace routes mirroring TracesAPI."""

    def __init__(self, transport: AsyncHttpTransport) -> None:
        self._transport = transport

    async def ingest(
        self,
        export: Mapping[str, Any],
        *,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
    ) -> TraceIngestResult:
        body = _prepare_ingest(export)
        response = await self._transport.request_json(
            method="POST",
            path="/v1/traces",
            json_body=body,
            headers=headers,
            timeout=timeout,
        )
        return _parse_ingest_result(response)

    async def ingest_bytes(
        self,
        body: Any,
        *,
        content_type: str,
        content_encoding: str = "identity",
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
    ) -> TraceIngestResult:
        payload = _validate_ingest_bytes(body, content_type, content_encoding)
        response = await self._transport.request_json(
            method="POST",
            path="/v1/traces",
            bytes_body=payload,
            content_type=content_type,
            content_encoding=content_encoding,
            headers=headers,
            timeout=timeout,
        )
        return _parse_ingest_result(response)

    async def list(
        self,
        *,
        query: Optional[str] = None,
        search_type: Any = None,
        level: Any = None,
        issue: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        filter: Optional[str] = None,
        range: Optional[str] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> TraceList:
        resolved_project_id = _validate_project_id(project_id)
        params = _list_query(
            query=query,
            search_type=search_type,
            level=level,
            issue=issue,
            limit=limit,
            cursor=cursor,
            filter_value=filter,
            range_value=range,
        )
        response = await self._transport.request_json(
            method="GET",
            path=_traces_path(resolved_project_id, ""),
            query=params,
            headers=headers,
            timeout=timeout,
        )
        return _parse_trace_list(response)

    async def get(
        self,
        trace_id: str,
        *,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> TraceOverview:
        resolved_project_id = _validate_project_id(project_id)
        parsed_id = _require_path_param(trace_id, "traceId")
        params = _get_query(limit=limit, cursor=cursor)
        response = await self._transport.request_json(
            method="GET",
            path=_traces_path(resolved_project_id, f"/{encode_path_segment(parsed_id)}"),
            query=params,
            headers=headers,
            timeout=timeout,
        )
        return _parse_trace_overview(response)

    async def spans(
        self,
        trace_id: str,
        *,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> TraceSpanList:
        resolved_project_id = _validate_project_id(project_id)
        parsed_id = _require_path_param(trace_id, "traceId")
        params = _get_query(limit=limit, cursor=cursor)
        response = await self._transport.request_json(
            method="GET",
            path=_traces_path(
                resolved_project_id, f"/{encode_path_segment(parsed_id)}/spans"
            ),
            query=params,
            headers=headers,
            timeout=timeout,
        )
        return _parse_span_list(response)
