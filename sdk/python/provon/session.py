"""Stateful incremental conversation session for the Provon guardrail API."""

import threading
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Protocol, Sequence, Tuple

from .client import (
    Provon,
    _build_envelope,
    _enforcement_from_error,
    _enforcement_from_result,
    _friendly_delta_entry,
    _is_cursor_rejection,
)
from .errors import ProvonAPIError
from .models import EnforcementResult, EvaluateResult

_MAX_RETAINED_INSTRUCTIONS = 8
_MAX_INSTRUCTION_CHARS = 2000
_MAX_DELIVERED_IDS = 1000


@dataclass
class GuardSessionState:
    """Durable per-conversation state tracked by :class:`GuardSession`."""

    cursor: Optional[str] = None
    delivered_ids: List[str] = field(default_factory=list)
    root_instructions: List[str] = field(default_factory=list)
    next_sequence: int = 0
    compacted: bool = False


class GuardSessionStore(Protocol):
    """Persistence boundary for :class:`GuardSession` state."""

    def load(self, conversation_id: str) -> Optional[GuardSessionState]:
        ...

    def save(self, conversation_id: str, state: GuardSessionState) -> None:
        ...


class InMemoryGuardSessionStore:
    """In-process store that deep-copies state on load and save."""

    def __init__(self) -> None:
        self._states: Dict[str, GuardSessionState] = {}

    def load(self, conversation_id: str) -> Optional[GuardSessionState]:
        state = self._states.get(conversation_id)
        return deepcopy(state) if state is not None else None

    def save(self, conversation_id: str, state: GuardSessionState) -> None:
        self._states[conversation_id] = deepcopy(state)


@dataclass
class _PreparedRequest:
    envelope: Dict[str, Any]
    state: GuardSessionState
    sent_ids: List[str]
    new_root_texts: List[str]
    next_sequence: int
    compacted: bool


def _bound_instruction(text: str) -> str:
    if len(text) <= _MAX_INSTRUCTION_CHARS:
        return text
    return text[-_MAX_INSTRUCTION_CHARS:]


def _normalize_roots(instructions: Sequence[str]) -> List[str]:
    normalized: List[str] = []
    for instruction in instructions:
        if not isinstance(instruction, str):
            continue
        bounded = _bound_instruction(instruction)
        if bounded:
            normalized.append(bounded)
    return normalized[-_MAX_RETAINED_INSTRUCTIONS:]


def _dedupe_cap(values: Sequence[str], cap: int) -> List[str]:
    seen: set = set()
    unique: List[str] = []
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        unique.append(value)
    return unique[-cap:]


def _copy_state(state: GuardSessionState, *, cursor: Optional[str]) -> GuardSessionState:
    return GuardSessionState(
        cursor=cursor,
        delivered_ids=list(state.delivered_ids),
        root_instructions=list(state.root_instructions),
        next_sequence=state.next_sequence,
        compacted=bool(state.compacted),
    )


class GuardSession:
    """Stateful incremental evaluator for one conversation.

    Tracks the server cursor, delivered delta entry ids, retained root-user
    instructions, generated entry-id sequence, and sticky compaction across
    calls. Pass a persistent :class:`GuardSessionStore` to share that state
    across processes or session instances.
    """

    def __init__(
        self,
        client: Provon,
        conversation_id: str,
        *,
        source: Optional[str] = None,
        store: Optional[GuardSessionStore] = None,
        runtime: Optional[Dict[str, Any]] = None,
        agent: Optional[Dict[str, Any]] = None,
        workspace: Optional[Dict[str, Any]] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
    ) -> None:
        self._client = client
        self._conversation_id = conversation_id
        self._source = source
        self._store = store if store is not None else InMemoryGuardSessionStore()
        self._runtime = runtime
        self._agent = agent
        self._workspace = workspace
        self._project_instructions = project_instructions
        self._lock = threading.Lock()

    @property
    def client(self) -> Provon:
        return self._client

    @property
    def conversation_id(self) -> str:
        return self._conversation_id

    @property
    def store(self) -> GuardSessionStore:
        return self._store

    def evaluate_tool_call(
        self,
        name: str,
        *,
        kind: str = "native_tool",
        arguments: Optional[Any] = None,
        call_id: Optional[str] = None,
        cwd: Optional[str] = None,
        justification: Optional[str] = None,
        mcp: Optional[Mapping[str, Any]] = None,
        network: Optional[Mapping[str, Any]] = None,
        files: Optional[Sequence[str]] = None,
        arguments_truncated: Optional[bool] = None,
        delta: Optional[Sequence[Mapping[str, Any]]] = None,
        is_compacted: Optional[bool] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        source: Optional[str] = None,
        runtime: Optional[Dict[str, Any]] = None,
        agent: Optional[Dict[str, Any]] = None,
        workspace: Optional[Dict[str, Any]] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
    ) -> EvaluateResult:
        """Evaluate one tool call within this conversation session.

        ``delta`` accepts friendly ``role``/``content`` entries or raw wire
        entries. Entries whose id was already delivered are dropped, missing
        ids are generated deterministically, and the cursor, delivered ids,
        retained root instructions, id sequence, and compaction flag are
        persisted only after the request succeeds.
        """
        with self._lock:
            prepared = self._prepare(
                name=name,
                kind=kind,
                arguments=arguments,
                call_id=call_id,
                cwd=cwd,
                justification=justification,
                mcp=mcp,
                network=network,
                files=files,
                arguments_truncated=arguments_truncated,
                delta=delta,
                is_compacted=is_compacted,
                source=source,
                runtime=runtime,
                agent=agent,
                workspace=workspace,
                project_instructions=project_instructions,
            )
            result, _ = self._evaluate_prepared(
                prepared,
                timeout=timeout,
                headers=headers,
                trace_id=trace_id,
                parent_span_id=parent_span_id,
            )
        return result

    def enforce_tool_call(
        self,
        name: str,
        *,
        kind: str = "native_tool",
        arguments: Optional[Any] = None,
        call_id: Optional[str] = None,
        cwd: Optional[str] = None,
        justification: Optional[str] = None,
        mcp: Optional[Mapping[str, Any]] = None,
        network: Optional[Mapping[str, Any]] = None,
        files: Optional[Sequence[str]] = None,
        arguments_truncated: Optional[bool] = None,
        delta: Optional[Sequence[Mapping[str, Any]]] = None,
        is_compacted: Optional[bool] = None,
        timeout: Optional[float] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        source: Optional[str] = None,
        runtime: Optional[Dict[str, Any]] = None,
        agent: Optional[Dict[str, Any]] = None,
        workspace: Optional[Dict[str, Any]] = None,
        project_instructions: Optional[List[Dict[str, Any]]] = None,
        on_ask: str = "deny",
    ) -> EnforcementResult:
        """Evaluate and enforce one tool call within this conversation session.

        Uses the same stateful request flow as :meth:`evaluate_tool_call` and
        applies the client's fail mode, action-hash verification, and
        ``on_ask`` confirmation policy.
        """
        try:
            with self._lock:
                prepared = self._prepare(
                    name=name,
                    kind=kind,
                    arguments=arguments,
                    call_id=call_id,
                    cwd=cwd,
                    justification=justification,
                    mcp=mcp,
                    network=network,
                    files=files,
                    arguments_truncated=arguments_truncated,
                    delta=delta,
                    is_compacted=is_compacted,
                    source=source,
                    runtime=runtime,
                    agent=agent,
                    workspace=workspace,
                    project_instructions=project_instructions,
                )
                result, envelope = self._evaluate_prepared(
                    prepared,
                    timeout=timeout,
                    headers=headers,
                    trace_id=trace_id,
                    parent_span_id=parent_span_id,
                )
        except Exception as exc:
            return _enforcement_from_error(exc, fail_mode=self._client.fail_mode)
        return _enforcement_from_result(
            result,
            envelope,
            fail_mode=self._client.fail_mode,
            on_ask=on_ask,
        )

    def _prepare(
        self,
        *,
        name: str,
        kind: str,
        arguments: Optional[Any],
        call_id: Optional[str],
        cwd: Optional[str],
        justification: Optional[str],
        mcp: Optional[Mapping[str, Any]],
        network: Optional[Mapping[str, Any]],
        files: Optional[Sequence[str]],
        arguments_truncated: Optional[bool],
        delta: Optional[Sequence[Mapping[str, Any]]],
        is_compacted: Optional[bool],
        source: Optional[str],
        runtime: Optional[Dict[str, Any]],
        agent: Optional[Dict[str, Any]],
        workspace: Optional[Dict[str, Any]],
        project_instructions: Optional[List[Dict[str, Any]]],
    ) -> _PreparedRequest:
        stored = self._store.load(self._conversation_id)
        state = deepcopy(stored) if stored is not None else GuardSessionState()
        delivered = set(state.delivered_ids)
        wire_entries: List[Dict[str, Any]] = []
        sent_ids: List[str] = []
        next_sequence = state.next_sequence
        for message in delta or ():
            entry = _friendly_delta_entry(message)
            entry_id = entry.get("id")
            if isinstance(entry_id, str) and entry_id:
                if entry_id in delivered:
                    continue
            else:
                while True:
                    entry_id = f"sdk:{next_sequence}"
                    next_sequence += 1
                    if entry_id not in delivered:
                        break
                entry["id"] = entry_id
            wire_entries.append(entry)
            sent_ids.append(entry_id)
            delivered.add(entry_id)

        new_root_texts: List[str] = []
        for entry in wire_entries:
            if entry.get("kind") == "user" and entry.get("source") == "root_user":
                text = entry.get("text")
                if isinstance(text, str):
                    trimmed = text.strip()
                    if trimmed:
                        new_root_texts.append(_bound_instruction(trimmed))

        retained_roots = _normalize_roots(state.root_instructions)
        compacted = bool(is_compacted) or bool(state.compacted)
        cursor = state.cursor if isinstance(state.cursor, str) and state.cursor else None
        envelope = _build_envelope(
            name=name,
            conversation_id=self._conversation_id,
            kind=kind,
            arguments=arguments,
            call_id=call_id,
            cwd=cwd,
            justification=justification,
            cursor=cursor,
            source=source if source is not None else self._source,
            delta=wire_entries,
            retained_user_instructions=retained_roots,
            is_compacted=compacted,
            runtime=runtime if runtime is not None else self._runtime,
            agent=agent if agent is not None else self._agent,
            workspace=workspace if workspace is not None else self._workspace,
            project_instructions=(
                project_instructions
                if project_instructions is not None
                else self._project_instructions
            ),
            mcp=mcp,
            network=network,
            files=files,
            arguments_truncated=arguments_truncated,
        )
        return _PreparedRequest(
            envelope=envelope,
            state=state,
            sent_ids=sent_ids,
            new_root_texts=new_root_texts,
            next_sequence=next_sequence,
            compacted=compacted,
        )

    def _evaluate_prepared(
        self,
        prepared: _PreparedRequest,
        *,
        timeout: Optional[float],
        headers: Optional[Mapping[str, str]],
        trace_id: Optional[str],
        parent_span_id: Optional[str],
    ) -> Tuple[EvaluateResult, Dict[str, Any]]:
        envelope = prepared.envelope
        evaluate_options: Dict[str, Any] = {
            "timeout": timeout,
            "headers": headers,
            "trace_id": trace_id,
            "parent_span_id": parent_span_id,
        }
        had_cursor = bool(envelope.get("cursor"))
        try:
            result = self._client.evaluate(envelope, **evaluate_options)
        except ProvonAPIError as exc:
            if not (had_cursor and _is_cursor_rejection(exc)):
                raise
            cleared = _copy_state(prepared.state, cursor=None)
            self._store.save(self._conversation_id, cleared)
            retry_envelope = dict(envelope)
            retry_envelope.pop("cursor", None)
            result = self._client.evaluate(retry_envelope, **evaluate_options)
            self._persist(prepared, result, previous_cursor=None)
            return result, retry_envelope

        sent_cursor = envelope.get("cursor")
        previous_cursor = sent_cursor if isinstance(sent_cursor, str) else None
        self._persist(prepared, result, previous_cursor=previous_cursor)
        return result, envelope

    def _persist(
        self,
        prepared: _PreparedRequest,
        result: EvaluateResult,
        *,
        previous_cursor: Optional[str],
    ) -> None:
        result_cursor = result.cursor
        if isinstance(result_cursor, str) and result_cursor:
            cursor = result_cursor
        else:
            cursor = previous_cursor
        delivered_ids = _dedupe_cap(
            [*prepared.state.delivered_ids, *prepared.sent_ids],
            _MAX_DELIVERED_IDS,
        )
        root_instructions = _normalize_roots(
            [*prepared.state.root_instructions, *prepared.new_root_texts]
        )
        self._store.save(
            self._conversation_id,
            GuardSessionState(
                cursor=cursor,
                delivered_ids=delivered_ids,
                root_instructions=root_instructions,
                next_sequence=prepared.next_sequence,
                compacted=prepared.compacted,
            ),
        )
