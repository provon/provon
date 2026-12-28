"""Project memory route family (/v1/memories...)."""

from typing import Any, Dict, List, Mapping, Optional, Sequence

from .errors import ProvonError
from .http import AsyncHttpTransport, HttpTransport, encode_path_segment
from .json import normalize_json
from .parse import (
    expect_record,
    optional_string,
    require_array,
    require_bool,
    require_enum,
    require_field,
    require_nullable_string,
    require_number,
    require_string,
    require_string_array,
)
from .types import (
    MemoryCitation,
    MemoryContext,
    MemoryDeleteResult,
    MemoryList,
    MemoryRecord,
)

MEMORY_KINDS = (
    "user_preference",
    "project_convention",
    "architecture_decision",
    "environment_fact",
    "workflow",
)
MEMORY_STATUSES = ("active", "archived")
MEMORY_CONTEXT_TIMEOUT = 4.0
MAX_QUERY_CHARS = 200


class _Unset:
    def __repr__(self) -> str:  # pragma: no cover - introspection helper
        return "UNSET"


UNSET = _Unset()


def _invalid_request(message: str) -> ProvonError:
    return ProvonError(message, code="invalid_request")


def _validate_project_id(project_id: Optional[str]) -> Optional[str]:
    if project_id is None:
        return None
    if not isinstance(project_id, str) or project_id == "":
        raise _invalid_request("project_id must be a non-empty string.")
    return project_id


def _memories_path(project_id: Optional[str], suffix: str) -> str:
    if project_id is not None:
        return f"/v1/projects/{encode_path_segment(project_id)}/memories{suffix}"
    return f"/v1/memories{suffix}"


def _require_memory_id(memory_id: Any) -> str:
    if not isinstance(memory_id, str) or memory_id == "":
        raise _invalid_request("memory_id must be a non-empty string.")
    return memory_id


def _optional_query(request_query: Any) -> Optional[str]:
    if request_query is None:
        return None
    if not isinstance(request_query, str):
        raise _invalid_request("query must be a string.")
    trimmed = request_query.strip()[:MAX_QUERY_CHARS]
    return trimmed if trimmed else None


def _validate_kind(kind: Optional[str]) -> Optional[str]:
    if kind is None:
        return None
    if not isinstance(kind, str) or kind not in MEMORY_KINDS:
        raise _invalid_request(f"kind must be one of: {', '.join(MEMORY_KINDS)}.")
    return kind


def _validate_limit(limit: Optional[int]) -> Optional[int]:
    if limit is None:
        return None
    if isinstance(limit, bool) or not isinstance(limit, int) or limit <= 0:
        raise _invalid_request("limit must be a positive integer.")
    return limit


def _validate_offset(offset: Optional[int]) -> Optional[int]:
    if offset is None:
        return None
    if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
        raise _invalid_request("offset must be a non-negative integer.")
    return offset


def _validate_topics(topics: Any) -> Optional[List[str]]:
    if topics is None:
        return None
    if isinstance(topics, (str, bytes)) or not isinstance(topics, Sequence):
        raise _invalid_request("topics must be an array of strings.")
    for item in topics:
        if not isinstance(item, str):
            raise _invalid_request("topics must be an array of strings.")
    return list(topics)


def _parse_citation(value: Any, path: str) -> MemoryCitation:
    record = expect_record(value, path)
    return MemoryCitation(
        conversation_id=require_string(record, "conversationId", path),
        trace_id=optional_string(record, "traceId", path),
        evidence_ref=optional_string(record, "evidenceRef", path),
        excerpt=optional_string(record, "excerpt", path),
    )


def _parse_memory_record(value: Any, path: str) -> MemoryRecord:
    record = expect_record(value, path)
    title: Optional[str] = None
    if "title" in record and record["title"] is not None:
        title = require_string(record, "title", path)
    citation_items = require_array(record, "citations", path)
    citations = [
        _parse_citation(item, f"{path}.citations[{index}]")
        for index, item in enumerate(citation_items)
    ]
    return MemoryRecord(
        id=require_string(record, "id", path),
        project_id=require_string(record, "projectId", path),
        kind=require_enum(record, "kind", path, MEMORY_KINDS),
        status=require_enum(record, "status", path, MEMORY_STATUSES),
        content=require_string(record, "content", path),
        title=title,
        topics=require_string_array(record, "topics", path),
        fingerprint=require_string(record, "fingerprint", path),
        citations=citations,
        created_at=require_number(record, "createdAt", path),
        updated_at=require_number(record, "updatedAt", path),
    )


def _parse_memory_list_body(payload: Mapping[str, Any]) -> List[MemoryRecord]:
    items = require_array(payload, "memories", "response")
    return [
        _parse_memory_record(item, f"response.memories[{index}]")
        for index, item in enumerate(items)
    ]


def _parse_context(payload: Any) -> MemoryContext:
    record = expect_record(payload, "response")
    memories = _parse_memory_list_body(record)
    context_text = require_nullable_string(record, "context", "response")
    if context_text is not None and not context_text.strip():
        context_text = None
    return MemoryContext(context=context_text, memories=memories)


def _parse_memory_list(payload: Any) -> MemoryList:
    record = expect_record(payload, "response")
    return MemoryList(memories=_parse_memory_list_body(record))


def _parse_memory_envelope(payload: Any) -> MemoryRecord:
    record = expect_record(payload, "response")
    memory_value = require_field(record, "memory", "response")
    return _parse_memory_record(memory_value, "response.memory")


def _build_create_body(
    kind: Any,
    content: Any,
    title: Any,
    topics: Any,
) -> Dict[str, Any]:
    parsed_kind = _validate_kind(kind)
    if parsed_kind is None:
        raise _invalid_request("kind is required.")
    if not isinstance(content, str):
        raise _invalid_request("content must be a string.")
    body: Dict[str, Any] = {"kind": parsed_kind, "content": content}
    if title is not None:
        body["title"] = title
    parsed_topics = _validate_topics(topics)
    if parsed_topics is not None:
        body["topics"] = parsed_topics
    normalized = normalize_json(body, "memory create")
    if not isinstance(normalized, Mapping):
        raise _invalid_request("memory create must be an object.")
    return dict(normalized)


def _build_update_body(
    kind: Any,
    content: Any,
    title: Any,
    status: Any,
    topics: Any,
) -> Dict[str, Any]:
    patch: Dict[str, Any] = {}
    if kind is not UNSET:
        parsed_kind = _validate_kind(kind)
        if parsed_kind is None:
            raise _invalid_request("kind is required.")
        patch["kind"] = parsed_kind
    if content is not UNSET:
        if not isinstance(content, str):
            raise _invalid_request("content must be a string.")
        patch["content"] = content
    if title is not UNSET:
        if title is not None and not isinstance(title, str):
            raise _invalid_request("title must be a string or null.")
        patch["title"] = title
    if status is not UNSET:
        if not isinstance(status, str) or status not in MEMORY_STATUSES:
            raise _invalid_request("status must be 'active' or 'archived'.")
        patch["status"] = status
    if topics is not UNSET:
        parsed_topics = _validate_topics(topics)
        patch["topics"] = parsed_topics if parsed_topics is not None else []
    normalized = normalize_json(patch, "memory update")
    if not isinstance(normalized, Mapping):
        raise _invalid_request("memory update must be an object.")
    return dict(normalized)


class MemoriesAPI:
    """Synchronous memory routes."""

    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    def context(
        self,
        *,
        limit: Optional[int] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryContext:
        resolved_project_id = _validate_project_id(project_id)
        response = self._transport.request_json(
            method="GET",
            path=_memories_path(resolved_project_id, "/context"),
            query={"limit": _validate_limit(limit)},
            headers=headers,
            timeout=timeout,
            default_timeout=MEMORY_CONTEXT_TIMEOUT,
        )
        return _parse_context(response)

    def list(
        self,
        *,
        kind: Optional[str] = None,
        status: Optional[str] = None,
        query: Optional[str] = None,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryList:
        resolved_project_id = _validate_project_id(project_id)
        parsed_kind = _validate_kind(kind)
        if status is not None and status not in ("active", "archived", "all"):
            raise _invalid_request("status must be 'active', 'archived' or 'all'.")
        response = self._transport.request_json(
            method="GET",
            path=_memories_path(resolved_project_id, ""),
            query={
                "kind": parsed_kind,
                "status": status,
                "q": _optional_query(query),
                "limit": _validate_limit(limit),
                "offset": _validate_offset(offset),
            },
            headers=headers,
            timeout=timeout,
        )
        return _parse_memory_list(response)

    def create(
        self,
        *,
        kind: str,
        content: str,
        title: Optional[str] = None,
        topics: Optional[Sequence[str]] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryRecord:
        resolved_project_id = _validate_project_id(project_id)
        body = _build_create_body(kind, content, title, topics)
        response = self._transport.request_json(
            method="POST",
            path=_memories_path(resolved_project_id, ""),
            json_body=body,
            headers=headers,
            timeout=timeout,
        )
        return _parse_memory_envelope(response)

    def get(
        self,
        memory_id: str,
        *,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryRecord:
        resolved_project_id = _validate_project_id(project_id)
        parsed_id = _require_memory_id(memory_id)
        response = self._transport.request_json(
            method="GET",
            path=_memories_path(resolved_project_id, f"/{encode_path_segment(parsed_id)}"),
            headers=headers,
            timeout=timeout,
        )
        return _parse_memory_envelope(response)

    def update(
        self,
        memory_id: str,
        *,
        kind: Any = UNSET,
        content: Any = UNSET,
        title: Any = UNSET,
        status: Any = UNSET,
        topics: Any = UNSET,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryRecord:
        resolved_project_id = _validate_project_id(project_id)
        parsed_id = _require_memory_id(memory_id)
        body = _build_update_body(kind, content, title, status, topics)
        response = self._transport.request_json(
            method="PATCH",
            path=_memories_path(resolved_project_id, f"/{encode_path_segment(parsed_id)}"),
            json_body=body,
            headers=headers,
            timeout=timeout,
        )
        return _parse_memory_envelope(response)

    def delete(
        self,
        memory_id: str,
        *,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryDeleteResult:
        resolved_project_id = _validate_project_id(project_id)
        parsed_id = _require_memory_id(memory_id)
        response = self._transport.request_json(
            method="DELETE",
            path=_memories_path(resolved_project_id, f"/{encode_path_segment(parsed_id)}"),
            headers=headers,
            timeout=timeout,
        )
        record = expect_record(response, "response")
        return MemoryDeleteResult(deleted=require_bool(record, "deleted", "response"))


class AsyncMemoriesAPI:
    """Asynchronous memory routes mirroring MemoriesAPI."""

    def __init__(self, transport: AsyncHttpTransport) -> None:
        self._transport = transport

    async def context(
        self,
        *,
        limit: Optional[int] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryContext:
        resolved_project_id = _validate_project_id(project_id)
        response = await self._transport.request_json(
            method="GET",
            path=_memories_path(resolved_project_id, "/context"),
            query={"limit": _validate_limit(limit)},
            headers=headers,
            timeout=timeout,
            default_timeout=MEMORY_CONTEXT_TIMEOUT,
        )
        return _parse_context(response)

    async def list(
        self,
        *,
        kind: Optional[str] = None,
        status: Optional[str] = None,
        query: Optional[str] = None,
        limit: Optional[int] = None,
        offset: Optional[int] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryList:
        resolved_project_id = _validate_project_id(project_id)
        parsed_kind = _validate_kind(kind)
        if status is not None and status not in ("active", "archived", "all"):
            raise _invalid_request("status must be 'active', 'archived' or 'all'.")
        response = await self._transport.request_json(
            method="GET",
            path=_memories_path(resolved_project_id, ""),
            query={
                "kind": parsed_kind,
                "status": status,
                "q": _optional_query(query),
                "limit": _validate_limit(limit),
                "offset": _validate_offset(offset),
            },
            headers=headers,
            timeout=timeout,
        )
        return _parse_memory_list(response)

    async def create(
        self,
        *,
        kind: str,
        content: str,
        title: Optional[str] = None,
        topics: Optional[Sequence[str]] = None,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryRecord:
        resolved_project_id = _validate_project_id(project_id)
        body = _build_create_body(kind, content, title, topics)
        response = await self._transport.request_json(
            method="POST",
            path=_memories_path(resolved_project_id, ""),
            json_body=body,
            headers=headers,
            timeout=timeout,
        )
        return _parse_memory_envelope(response)

    async def get(
        self,
        memory_id: str,
        *,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryRecord:
        resolved_project_id = _validate_project_id(project_id)
        parsed_id = _require_memory_id(memory_id)
        response = await self._transport.request_json(
            method="GET",
            path=_memories_path(resolved_project_id, f"/{encode_path_segment(parsed_id)}"),
            headers=headers,
            timeout=timeout,
        )
        return _parse_memory_envelope(response)

    async def update(
        self,
        memory_id: str,
        *,
        kind: Any = UNSET,
        content: Any = UNSET,
        title: Any = UNSET,
        status: Any = UNSET,
        topics: Any = UNSET,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryRecord:
        resolved_project_id = _validate_project_id(project_id)
        parsed_id = _require_memory_id(memory_id)
        body = _build_update_body(kind, content, title, status, topics)
        response = await self._transport.request_json(
            method="PATCH",
            path=_memories_path(resolved_project_id, f"/{encode_path_segment(parsed_id)}"),
            json_body=body,
            headers=headers,
            timeout=timeout,
        )
        return _parse_memory_envelope(response)

    async def delete(
        self,
        memory_id: str,
        *,
        project_id: Optional[str] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> MemoryDeleteResult:
        resolved_project_id = _validate_project_id(project_id)
        parsed_id = _require_memory_id(memory_id)
        response = await self._transport.request_json(
            method="DELETE",
            path=_memories_path(resolved_project_id, f"/{encode_path_segment(parsed_id)}"),
            headers=headers,
            timeout=timeout,
        )
        record = expect_record(response, "response")
        return MemoryDeleteResult(deleted=require_bool(record, "deleted", "response"))
