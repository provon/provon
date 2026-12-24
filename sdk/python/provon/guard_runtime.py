"""Per-client guard runtime: options, cursor retry, failure handling, locks."""

import asyncio
import threading
from collections.abc import Mapping
from typing import Any, Callable, Dict, List, Optional, Tuple

from .enforcement import (
    classify_guard_evaluation,
    handle_guard_failure,
    is_cursor_rejection,
    resolve_guard_options,
)
from .errors import ProvonError
from .evaluation import parse_evaluation
from .guard_request import (
    PreparedGuardRequest,
    prepare_guard_envelope,
    prepare_guard_request,
)
from .http import AsyncHttpTransport, HttpTransport, encode_path_segment
from .types import GuardEvaluation, GuardRequest, GuardVerdict


def guard_path(project_id: Optional[str]) -> str:
    if project_id is not None:
        return f"/v1/projects/{encode_path_segment(project_id)}/guard"
    return "/v1/guard"


def _resolve_record_decision(value: Any, default: bool) -> bool:
    if value is None:
        return default
    if not isinstance(value, bool):
        raise ProvonError("record_decision must be a boolean.", code="invalid_request")
    return value


def _validate_headers(headers: Any) -> Optional[Mapping[str, str]]:
    if headers is None:
        return None
    if not isinstance(headers, Mapping):
        raise ProvonError("headers must be a mapping.", code="invalid_request")
    return headers


class GuardRuntime:
    """Shared guard runtime for one synchronous Provon client."""

    def __init__(
        self,
        transport: HttpTransport,
        failure_handling: str,
        record_decision: bool,
        session_store: Any,
    ) -> None:
        self.transport = transport
        self.failure_handling = failure_handling
        self.record_decision = record_decision
        self.session_store = session_store
        self._locks_guard = threading.Lock()
        self._locks: Dict[str, List[Any]] = {}

    def resolve_options(
        self,
        *,
        on_failure: Optional[str],
        on_ask: Optional[str],
        timeout: Optional[float] = None,
        project_id: Optional[str] = None,
    ) -> Tuple[str, str]:
        return resolve_guard_options(
            on_failure=on_failure,
            on_ask=on_ask,
            default_on_failure=self.failure_handling,
            timeout=timeout,
            project_id=project_id,
        )

    def decide(
        self,
        request: GuardRequest,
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
        resolved_failure, resolved_ask = self.resolve_options(
            on_failure=on_failure,
            on_ask=on_ask,
            timeout=timeout,
            project_id=project_id,
        )
        try:
            prepared = prepare_guard_request(request)
            return self._decide_prepared(
                prepared,
                resolved_failure=resolved_failure,
                resolved_ask=resolved_ask,
                project_id=project_id,
                trace_id=trace_id,
                parent_span_id=parent_span_id,
                headers=headers,
                timeout=timeout,
                record_decision=record_decision,
            )
        except Exception as error:
            return handle_guard_failure(error, resolved_failure)

    def decide_envelope(
        self,
        envelope: Any,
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
        resolved_failure, resolved_ask = self.resolve_options(
            on_failure=on_failure,
            on_ask=on_ask,
            timeout=timeout,
            project_id=project_id,
        )
        try:
            prepared = prepare_guard_envelope(envelope)
            return self._decide_prepared(
                prepared,
                resolved_failure=resolved_failure,
                resolved_ask=resolved_ask,
                project_id=project_id,
                trace_id=trace_id,
                parent_span_id=parent_span_id,
                headers=headers,
                timeout=timeout,
                record_decision=record_decision,
            )
        except Exception as error:
            return handle_guard_failure(error, resolved_failure)

    def _decide_prepared(
        self,
        prepared: PreparedGuardRequest,
        *,
        resolved_failure: str,
        resolved_ask: str,
        project_id: Optional[str],
        trace_id: Optional[str],
        parent_span_id: Optional[str],
        headers: Optional[Mapping[str, str]],
        timeout: Optional[float],
        record_decision: Optional[bool],
    ) -> GuardVerdict:
        evaluation, _ = self.evaluate_body(
            prepared.body,
            project_id=project_id,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
            headers=headers,
            timeout=timeout,
            record_decision=record_decision,
        )
        return classify_guard_evaluation(
            evaluation,
            prepared.tool_call,
            on_failure=resolved_failure,
            on_ask=resolved_ask,
        )

    def evaluate_body(
        self,
        body: Dict[str, Any],
        *,
        project_id: Optional[str] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
        record_decision: Optional[bool] = None,
    ) -> Tuple[GuardEvaluation, bool]:
        """Send one normalized body; retry once without cursor on rejection."""
        record_flag = _resolve_record_decision(record_decision, self.record_decision)
        request_headers = _validate_headers(headers)
        try:
            response = self.transport.request_json(
                method="POST",
                path=guard_path(project_id),
                json_body=body,
                headers=request_headers,
                trace_id=trace_id,
                parent_span_id=parent_span_id,
                record_decision=record_flag,
                timeout=timeout,
            )
            return parse_evaluation(response), False
        except ProvonError as error:
            if "cursor" in body and body["cursor"] is not None and is_cursor_rejection(error):
                retried = {key: value for key, value in body.items() if key != "cursor"}
                response = self.transport.request_json(
                    method="POST",
                    path=guard_path(project_id),
                    json_body=retried,
                    headers=request_headers,
                    trace_id=trace_id,
                    parent_span_id=parent_span_id,
                    record_decision=record_flag,
                    timeout=timeout,
                )
                return parse_evaluation(response), True
            raise

    def _acquire_lock(self, conversation_id: str) -> threading.Lock:
        with self._locks_guard:
            entry = self._locks.get(conversation_id)
            if entry is None:
                entry = [threading.Lock(), 0]
                self._locks[conversation_id] = entry
            entry[1] += 1
            return entry[0]

    def _release_lock(self, conversation_id: str, lock: threading.Lock) -> None:
        with self._locks_guard:
            entry = self._locks.get(conversation_id)
            if entry is not None and entry[0] is lock:
                entry[1] -= 1
                if entry[1] == 0:
                    del self._locks[conversation_id]

    def run_locked(self, conversation_id: str, task: Callable[[], Any]) -> Any:
        lock = self._acquire_lock(conversation_id)
        lock.acquire()
        try:
            return task()
        finally:
            lock.release()
            self._release_lock(conversation_id, lock)


class AsyncGuardRuntime:
    """Shared guard runtime for one asynchronous AsyncProvon client."""

    def __init__(
        self,
        transport: AsyncHttpTransport,
        failure_handling: str,
        record_decision: bool,
        session_store: Any,
    ) -> None:
        self.transport = transport
        self.failure_handling = failure_handling
        self.record_decision = record_decision
        self.session_store = session_store
        self._locks: Dict[str, List[Any]] = {}

    def resolve_options(
        self,
        *,
        on_failure: Optional[str],
        on_ask: Optional[str],
        timeout: Optional[float] = None,
        project_id: Optional[str] = None,
    ) -> Tuple[str, str]:
        return resolve_guard_options(
            on_failure=on_failure,
            on_ask=on_ask,
            default_on_failure=self.failure_handling,
            timeout=timeout,
            project_id=project_id,
        )

    async def decide(
        self,
        request: GuardRequest,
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
        resolved_failure, resolved_ask = self.resolve_options(
            on_failure=on_failure,
            on_ask=on_ask,
            timeout=timeout,
            project_id=project_id,
        )
        try:
            prepared = prepare_guard_request(request)
            return await self._decide_prepared(
                prepared,
                resolved_failure=resolved_failure,
                resolved_ask=resolved_ask,
                project_id=project_id,
                trace_id=trace_id,
                parent_span_id=parent_span_id,
                headers=headers,
                timeout=timeout,
                record_decision=record_decision,
            )
        except Exception as error:
            return handle_guard_failure(error, resolved_failure)

    async def decide_envelope(
        self,
        envelope: Any,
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
        resolved_failure, resolved_ask = self.resolve_options(
            on_failure=on_failure,
            on_ask=on_ask,
            timeout=timeout,
            project_id=project_id,
        )
        try:
            prepared = prepare_guard_envelope(envelope)
            return await self._decide_prepared(
                prepared,
                resolved_failure=resolved_failure,
                resolved_ask=resolved_ask,
                project_id=project_id,
                trace_id=trace_id,
                parent_span_id=parent_span_id,
                headers=headers,
                timeout=timeout,
                record_decision=record_decision,
            )
        except Exception as error:
            return handle_guard_failure(error, resolved_failure)

    async def _decide_prepared(
        self,
        prepared: PreparedGuardRequest,
        *,
        resolved_failure: str,
        resolved_ask: str,
        project_id: Optional[str],
        trace_id: Optional[str],
        parent_span_id: Optional[str],
        headers: Optional[Mapping[str, str]],
        timeout: Optional[float],
        record_decision: Optional[bool],
    ) -> GuardVerdict:
        evaluation, _ = await self.evaluate_body(
            prepared.body,
            project_id=project_id,
            trace_id=trace_id,
            parent_span_id=parent_span_id,
            headers=headers,
            timeout=timeout,
            record_decision=record_decision,
        )
        return classify_guard_evaluation(
            evaluation,
            prepared.tool_call,
            on_failure=resolved_failure,
            on_ask=resolved_ask,
        )

    async def evaluate_body(
        self,
        body: Dict[str, Any],
        *,
        project_id: Optional[str] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
        timeout: Optional[float] = None,
        record_decision: Optional[bool] = None,
    ) -> Tuple[GuardEvaluation, bool]:
        record_flag = _resolve_record_decision(record_decision, self.record_decision)
        request_headers = _validate_headers(headers)
        try:
            response = await self.transport.request_json(
                method="POST",
                path=guard_path(project_id),
                json_body=body,
                headers=request_headers,
                trace_id=trace_id,
                parent_span_id=parent_span_id,
                record_decision=record_flag,
                timeout=timeout,
            )
            return parse_evaluation(response), False
        except ProvonError as error:
            if "cursor" in body and body["cursor"] is not None and is_cursor_rejection(error):
                retried = {key: value for key, value in body.items() if key != "cursor"}
                response = await self.transport.request_json(
                    method="POST",
                    path=guard_path(project_id),
                    json_body=retried,
                    headers=request_headers,
                    trace_id=trace_id,
                    parent_span_id=parent_span_id,
                    record_decision=record_flag,
                    timeout=timeout,
                )
                return parse_evaluation(response), True
            raise

    def _acquire_lock(self, conversation_id: str) -> asyncio.Lock:
        entry = self._locks.get(conversation_id)
        if entry is None:
            entry = [asyncio.Lock(), 0]
            self._locks[conversation_id] = entry
        entry[1] += 1
        return entry[0]

    def _release_lock(self, conversation_id: str, lock: asyncio.Lock) -> None:
        entry = self._locks.get(conversation_id)
        if entry is not None and entry[0] is lock:
            entry[1] -= 1
            if entry[1] == 0:
                del self._locks[conversation_id]

    async def run_locked(self, conversation_id: str, task: Callable[[], Any]) -> Any:
        lock = self._acquire_lock(conversation_id)
        await lock.acquire()
        try:
            return await task()
        finally:
            lock.release()
            self._release_lock(conversation_id, lock)
