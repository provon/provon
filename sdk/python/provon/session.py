"""Stateful incremental conversation sessions for the guard API."""

import inspect
import threading
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, Dict, List, Optional, Protocol, Tuple

from .enforcement import classify_guard_evaluation, handle_guard_failure
from .errors import ProvonError
from .guard_request import build_session_request_body, transcript_entry_to_wire
from .guard_runtime import AsyncGuardRuntime, GuardRuntime
from .types import (
    GuardSessionRecord,
    GuardSessionState,
    GuardVerdict,
    SessionRequest,
    TranscriptEntry,
)

MAX_DELIVERED_IDS = 1_000
MAX_RETAINED_INSTRUCTIONS = 8
MAX_RETAINED_INSTRUCTION_CHARS = 2_000


class GuardSessionStore(Protocol):
    """Persistence boundary for GuardSession state with compare-and-set writes."""

    def load(self, conversation_id: str) -> Any:
        ...

    def save(
        self,
        conversation_id: str,
        state: GuardSessionState,
        expected_revision: Optional[int],
    ) -> Any:
        ...


class MemoryGuardSessionStore:
    """Default in-process store: deep copies state and enforces CAS revisions."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._records: Dict[str, GuardSessionRecord] = {}

    def load(self, conversation_id: str) -> Optional[GuardSessionRecord]:
        with self._lock:
            record = self._records.get(conversation_id)
            return _clone_record(record) if record is not None else None

    def save(
        self,
        conversation_id: str,
        state: GuardSessionState,
        expected_revision: Optional[int],
    ) -> bool:
        with self._lock:
            current = self._records.get(conversation_id)
            if expected_revision is None:
                if current is not None:
                    return False
                self._records[conversation_id] = GuardSessionRecord(
                    revision=1, state=_clone_state(state)
                )
                return True
            if current is None or current.revision != expected_revision:
                return False
            self._records[conversation_id] = GuardSessionRecord(
                revision=expected_revision + 1, state=_clone_state(state)
            )
            return True


def _store_error(message: str, cause: Optional[BaseException] = None) -> ProvonError:
    error = ProvonError(message, code="session_store_error")
    if cause is not None:
        error.__cause__ = cause
    return error


def _empty_state() -> GuardSessionState:
    return GuardSessionState(
        schema_version=1,
        cursor=None,
        delivered_ids=[],
        retained_instructions=[],
        next_sequence=0,
        compacted=False,
    )


def _clone_state(state: GuardSessionState) -> GuardSessionState:
    return GuardSessionState(
        schema_version=1,
        cursor=state.cursor,
        delivered_ids=list(state.delivered_ids),
        retained_instructions=list(state.retained_instructions),
        next_sequence=state.next_sequence,
        compacted=bool(state.compacted),
    )


def _clone_record(record: GuardSessionRecord) -> GuardSessionRecord:
    return GuardSessionRecord(revision=record.revision, state=_clone_state(record.state))


def _validate_record(record: Any) -> GuardSessionRecord:
    if not isinstance(record, GuardSessionRecord):
        raise _store_error("Guard session store returned an invalid record.")
    revision = record.revision
    if isinstance(revision, bool) or not isinstance(revision, int) or revision < 0:
        raise _store_error("Guard session store returned an invalid revision.")
    state = record.state
    if not isinstance(state, GuardSessionState):
        raise _store_error("Guard session store returned an invalid state.")
    if state.schema_version != 1:
        raise _store_error("Guard session store returned an unsupported state schemaVersion.")
    if state.cursor is not None and not isinstance(state.cursor, str):
        raise _store_error("Guard session store returned an invalid cursor.")
    if not isinstance(state.delivered_ids, list) or not all(
        isinstance(item, str) for item in state.delivered_ids
    ):
        raise _store_error("Guard session store returned invalid deliveredIds.")
    if not isinstance(state.retained_instructions, list) or not all(
        isinstance(item, str) for item in state.retained_instructions
    ):
        raise _store_error("Guard session store returned invalid retainedInstructions.")
    if (
        isinstance(state.next_sequence, bool)
        or not isinstance(state.next_sequence, int)
        or state.next_sequence < 0
    ):
        raise _store_error("Guard session store returned an invalid nextSequence.")
    if not isinstance(state.compacted, bool):
        raise _store_error("Guard session store returned an invalid compacted flag.")
    return GuardSessionRecord(revision=revision, state=_clone_state(state))


def _bound_tail(text: str, maximum: int) -> str:
    if len(text) <= maximum:
        return text
    return text[len(text) - maximum :]


def _normalize_instructions(instructions: Sequence[str]) -> List[str]:
    normalized: List[str] = []
    for instruction in instructions:
        trimmed = instruction.strip()
        if not trimmed:
            continue
        normalized.append(_bound_tail(trimmed, MAX_RETAINED_INSTRUCTION_CHARS))
    return normalized[-MAX_RETAINED_INSTRUCTIONS:]


def _merge_instructions(existing: Sequence[str], added: Sequence[str]) -> List[str]:
    return _normalize_instructions([*existing, *added])


def _merge_ids(existing: Sequence[str], added: Sequence[str]) -> List[str]:
    seen = set()
    merged: List[str] = []
    for item in [*existing, *added]:
        if item in seen:
            continue
        seen.add(item)
        merged.append(item)
    return merged[-MAX_DELIVERED_IDS:]


@dataclass
class _SessionDefaults:
    source: Optional[str] = None
    runtime: Optional[Any] = None
    agent: Optional[Any] = None
    workspace: Optional[Any] = None
    project_instructions: Optional[Any] = None


@dataclass
class _PreparedTurn:
    body: Dict[str, Any]
    tool_call: Tuple[str, str, Any]
    sent_ids: List[str]
    new_root_texts: List[str]
    next_sequence: int
    compacted: bool


def _build_turn(
    conversation_id: str,
    request: SessionRequest,
    state: GuardSessionState,
    defaults: _SessionDefaults,
) -> _PreparedTurn:
    if not isinstance(request, SessionRequest):
        raise ProvonError("Guard request must be an object.", code="invalid_request")
    delta = request.delta
    if delta is not None and (
        isinstance(delta, (str, bytes, Mapping)) or not isinstance(delta, Sequence)
    ):
        raise ProvonError("delta must be an array.", code="invalid_request")

    delivered = set(state.delivered_ids)
    wire_delta: List[Dict[str, Any]] = []
    sent_ids: List[str] = []
    new_root_texts: List[str] = []
    sequence = state.next_sequence

    for raw_entry in delta or []:
        if isinstance(raw_entry, TranscriptEntry):
            provided_id = raw_entry.id
        elif isinstance(raw_entry, Mapping):
            provided_id = raw_entry.get("id")
        else:
            raise ProvonError("delta entries must be objects.", code="invalid_request")
        if provided_id is not None and not isinstance(provided_id, str):
            raise ProvonError("delta entry id must be a string.", code="invalid_request")
        if isinstance(provided_id, str) and provided_id:
            if provided_id in delivered:
                continue
            entry_id = provided_id
        else:
            while True:
                candidate = f"sdk:{sequence}"
                sequence += 1
                if candidate not in delivered:
                    entry_id = candidate
                    break
        if isinstance(raw_entry, TranscriptEntry):
            entry = replace(raw_entry, id=entry_id)
            wire_entry = transcript_entry_to_wire(entry)
            kind = entry.kind
            source = entry.source
            text = entry.text
        else:
            wire_entry = dict(raw_entry)
            wire_entry["id"] = entry_id
            kind = wire_entry.get("kind")
            source = wire_entry.get("source")
            text = wire_entry.get("text")
        wire_delta.append(wire_entry)
        sent_ids.append(entry_id)
        delivered.add(entry_id)
        if kind == "user" and source == "root_user" and isinstance(text, str):
            trimmed = _bound_tail(text.strip(), MAX_RETAINED_INSTRUCTION_CHARS)
            if trimmed:
                new_root_texts.append(trimmed)

    compacted = (request.is_compacted is True) or bool(state.compacted)
    source = request.source if request.source is not None else defaults.source
    runtime = request.runtime if request.runtime is not None else defaults.runtime
    agent = request.agent if request.agent is not None else defaults.agent
    workspace = request.workspace if request.workspace is not None else defaults.workspace
    project_instructions = (
        request.project_instructions
        if request.project_instructions is not None
        else defaults.project_instructions
    )
    cursor = state.cursor if isinstance(state.cursor, str) and state.cursor else None
    prepared = build_session_request_body(
        request,
        conversation_id=conversation_id,
        delta=wire_delta,
        cursor=cursor,
        source=source,
        retained_user_instructions=_normalize_instructions(state.retained_instructions),
        is_compacted=compacted,
        runtime=runtime,
        agent=agent,
        workspace=workspace,
        project_instructions=project_instructions,
    )
    return _PreparedTurn(
        body=prepared.body,
        tool_call=prepared.tool_call,
        sent_ids=sent_ids,
        new_root_texts=new_root_texts,
        next_sequence=sequence,
        compacted=compacted,
    )


def _next_state(
    state: GuardSessionState,
    turn: _PreparedTurn,
    cursor: Optional[str],
    cursor_cleared: bool,
) -> GuardSessionState:
    if cursor is not None and cursor != "":
        next_cursor: Optional[str] = cursor
    elif cursor_cleared:
        next_cursor = None
    else:
        next_cursor = state.cursor
    return GuardSessionState(
        schema_version=1,
        cursor=next_cursor,
        delivered_ids=_merge_ids(state.delivered_ids, turn.sent_ids),
        retained_instructions=_merge_instructions(state.retained_instructions, turn.new_root_texts),
        next_sequence=turn.next_sequence,
        compacted=turn.compacted,
    )


class GuardSession:
    """Stateful incremental evaluator for one conversation."""

    def __init__(
        self,
        client: Any,
        conversation_id: str,
        *,
        source: Optional[str] = None,
        store: Optional[GuardSessionStore] = None,
        runtime: Optional[Any] = None,
        agent: Optional[Any] = None,
        workspace: Optional[Any] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
    ) -> None:
        guard_runtime = getattr(client, "_guard_runtime", None)
        if not isinstance(guard_runtime, GuardRuntime):
            raise ProvonError("GuardSession requires a Provon client.", code="invalid_configuration")
        if not isinstance(conversation_id, str) or not conversation_id.strip():
            raise ProvonError(
                "GuardSession requires a non-empty conversation_id.",
                code="invalid_configuration",
            )
        self._client = client
        self._runtime = guard_runtime
        self._conversation_id = conversation_id
        self._store: Any = store if store is not None else guard_runtime.session_store
        self._defaults = _SessionDefaults(
            source=source,
            runtime=runtime,
            agent=agent,
            workspace=workspace,
            project_instructions=project_instructions,
        )

    @property
    def client(self) -> Any:
        return self._client

    @property
    def conversation_id(self) -> str:
        return self._conversation_id

    @property
    def store(self) -> GuardSessionStore:
        return self._store

    def decide(
        self,
        request: SessionRequest,
        *,
        on_failure: Optional[str] = None,
        on_ask: Optional[str] = None,
        project_id: Optional[str] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
        record_decision: Optional[bool] = None,
    ) -> GuardVerdict:
        resolved_failure, resolved_ask = self._runtime.resolve_options(
            on_failure=on_failure,
            on_ask=on_ask,
            timeout=timeout,
            project_id=project_id,
        )

        def task() -> GuardVerdict:
            try:
                record = self._load_record()
                state = _clone_state(record.state) if record is not None else _empty_state()
                turn = _build_turn(
                    self._conversation_id,
                    request,
                    state,
                    self._defaults,
                )
                evaluation, cursor_cleared = self._runtime.evaluate_body(
                    turn.body,
                    project_id=project_id,
                    trace_id=trace_id,
                    parent_span_id=parent_span_id,
                    headers=headers,
                    timeout=timeout,
                    record_decision=record_decision,
                )
                next_state = _next_state(state, turn, evaluation.cursor, cursor_cleared)
                expected_revision = record.revision if record is not None else None
                self._save_state(next_state, expected_revision)
                return classify_guard_evaluation(
                    evaluation,
                    turn.tool_call,
                    on_failure=resolved_failure,
                    on_ask=resolved_ask,
                )
            except Exception as error:
                return handle_guard_failure(error, resolved_failure)

        return self._runtime.run_locked(self._conversation_id, task)

    def _load_record(self) -> Optional[GuardSessionRecord]:
        try:
            loaded = self._store.load(self._conversation_id)
        except Exception as error:
            raise _store_error("Failed to load guard session state.", error)
        if loaded is None:
            return None
        return _validate_record(loaded)

    def _save_state(self, state: GuardSessionState, expected_revision: Optional[int]) -> None:
        try:
            saved = self._store.save(
                self._conversation_id, _clone_state(state), expected_revision
            )
        except Exception as error:
            raise _store_error("Failed to save guard session state.", error)
        if not isinstance(saved, bool):
            raise _store_error("Guard session store returned an invalid save result.")
        if not saved:
            raise ProvonError("Guard session state changed concurrently.", code="session_conflict")


class AsyncGuardSession:
    """Async stateful incremental evaluator for one conversation."""

    def __init__(
        self,
        client: Any,
        conversation_id: str,
        *,
        source: Optional[str] = None,
        store: Optional[GuardSessionStore] = None,
        runtime: Optional[Any] = None,
        agent: Optional[Any] = None,
        workspace: Optional[Any] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
    ) -> None:
        guard_runtime = getattr(client, "_guard_runtime", None)
        if not isinstance(guard_runtime, AsyncGuardRuntime):
            raise ProvonError(
                "AsyncGuardSession requires an AsyncProvon client.",
                code="invalid_configuration",
            )
        if not isinstance(conversation_id, str) or not conversation_id.strip():
            raise ProvonError(
                "GuardSession requires a non-empty conversation_id.",
                code="invalid_configuration",
            )
        self._client = client
        self._runtime = guard_runtime
        self._conversation_id = conversation_id
        self._store: Any = store if store is not None else guard_runtime.session_store
        self._defaults = _SessionDefaults(
            source=source,
            runtime=runtime,
            agent=agent,
            workspace=workspace,
            project_instructions=project_instructions,
        )

    @property
    def client(self) -> Any:
        return self._client

    @property
    def conversation_id(self) -> str:
        return self._conversation_id

    @property
    def store(self) -> GuardSessionStore:
        return self._store

    async def decide(
        self,
        request: SessionRequest,
        *,
        on_failure: Optional[str] = None,
        on_ask: Optional[str] = None,
        project_id: Optional[str] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
        record_decision: Optional[bool] = None,
    ) -> GuardVerdict:
        resolved_failure, resolved_ask = self._runtime.resolve_options(
            on_failure=on_failure,
            on_ask=on_ask,
            timeout=timeout,
            project_id=project_id,
        )

        async def task() -> GuardVerdict:
            try:
                record = await self._load_record()
                state = _clone_state(record.state) if record is not None else _empty_state()
                turn = _build_turn(
                    self._conversation_id,
                    request,
                    state,
                    self._defaults,
                )
                evaluation, cursor_cleared = await self._runtime.evaluate_body(
                    turn.body,
                    project_id=project_id,
                    trace_id=trace_id,
                    parent_span_id=parent_span_id,
                    headers=headers,
                    timeout=timeout,
                    record_decision=record_decision,
                )
                next_state = _next_state(state, turn, evaluation.cursor, cursor_cleared)
                expected_revision = record.revision if record is not None else None
                await self._save_state(next_state, expected_revision)
                return classify_guard_evaluation(
                    evaluation,
                    turn.tool_call,
                    on_failure=resolved_failure,
                    on_ask=resolved_ask,
                )
            except Exception as error:
                return handle_guard_failure(error, resolved_failure)

        return await self._runtime.run_locked(self._conversation_id, task)

    async def _load_record(self) -> Optional[GuardSessionRecord]:
        try:
            loaded = self._store.load(self._conversation_id)
            if inspect.isawaitable(loaded):
                loaded = await loaded
        except Exception as error:
            raise _store_error("Failed to load guard session state.", error)
        if loaded is None:
            return None
        return _validate_record(loaded)

    async def _save_state(self, state: GuardSessionState, expected_revision: Optional[int]) -> None:
        try:
            saved = self._store.save(
                self._conversation_id, _clone_state(state), expected_revision
            )
            if inspect.isawaitable(saved):
                saved = await saved
        except Exception as error:
            raise _store_error("Failed to save guard session state.", error)
        if not isinstance(saved, bool):
            raise _store_error("Guard session store returned an invalid save result.")
        if not saved:
            raise ProvonError("Guard session state changed concurrently.", code="session_conflict")
