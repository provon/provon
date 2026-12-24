"""Root clients for the Provon public HTTP API."""

import math
from collections.abc import Mapping
from typing import Any, Optional

import httpx

from .errors import ProvonError
from .guard_api import AsyncGuardAPI, GuardAPI
from .guard_runtime import AsyncGuardRuntime, GuardRuntime
from .http import (
    DEFAULT_BASE_URL,
    DEFAULT_TIMEOUT,
    AsyncHttpTransport,
    HttpTransport,
)
from .memories import AsyncMemoriesAPI, MemoriesAPI
from .session import MemoryGuardSessionStore
from .traces import AsyncTracesAPI, TracesAPI

FAILURE_HANDLINGS = ("throw", "open", "closed")


def _validate_client_options(
    *,
    api_key: Any,
    base_url: Any,
    timeout: Any,
    headers: Any,
    failure_handling: Any,
    record_decision: Any,
    session_store: Any,
) -> tuple:
    if not isinstance(api_key, str) or api_key == "":
        raise ProvonError("Provon requires a non-empty api_key.", code="invalid_configuration")
    if not isinstance(base_url, str) or base_url == "":
        raise ProvonError("base_url must be a non-empty string.", code="invalid_configuration")
    normalized_base_url = base_url.rstrip("/")
    if normalized_base_url == "":
        raise ProvonError("base_url must be a non-empty string.", code="invalid_configuration")
    if (
        isinstance(timeout, bool)
        or not isinstance(timeout, (int, float))
        or not math.isfinite(float(timeout))
        or timeout <= 0
    ):
        raise ProvonError(
            "timeout must be a positive number of seconds.", code="invalid_configuration"
        )
    if failure_handling not in FAILURE_HANDLINGS:
        raise ProvonError(
            "failure_handling must be 'throw', 'open' or 'closed'.",
            code="invalid_configuration",
        )
    if not isinstance(record_decision, bool):
        raise ProvonError("record_decision must be a boolean.", code="invalid_configuration")
    if headers is not None and not isinstance(headers, Mapping):
        raise ProvonError("headers must be a mapping.", code="invalid_configuration")
    if session_store is not None and (
        not callable(getattr(session_store, "load", None))
        or not callable(getattr(session_store, "save", None))
    ):
        raise ProvonError(
            "session_store must implement load and save.", code="invalid_configuration"
        )
    return normalized_base_url, float(timeout)


class Provon:
    """Synchronous client for the Provon public HTTP API.

    Methods are grouped by HTTP route family: :attr:`guard` (POST /v1/guard
    and GuardSession), :attr:`memories` (/v1/memories...), and :attr:`traces`
    (/v1/traces...). Pass ``project_id`` per call to target the
    ``/v1/projects/:projectId/...`` route where the API provides one.
    """

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = DEFAULT_TIMEOUT,
        transport: Optional[httpx.BaseTransport] = None,
        headers: Optional[Mapping[str, str]] = None,
        failure_handling: str = "throw",
        record_decision: bool = True,
        session_store: Optional[Any] = None,
    ) -> None:
        normalized_base_url, timeout_seconds = _validate_client_options(
            api_key=api_key,
            base_url=base_url,
            timeout=timeout,
            headers=headers,
            failure_handling=failure_handling,
            record_decision=record_decision,
            session_store=session_store,
        )
        self._api_key = api_key
        self._base_url = normalized_base_url
        self._transport = HttpTransport(
            api_key=api_key,
            base_url=normalized_base_url,
            timeout=timeout_seconds,
            transport=transport,
            headers=headers,
        )
        store = session_store if session_store is not None else MemoryGuardSessionStore()
        self._guard_runtime = GuardRuntime(
            self._transport,
            failure_handling=failure_handling,
            record_decision=record_decision,
            session_store=store,
        )
        self.guard = GuardAPI(self, self._guard_runtime)
        self.memories = MemoriesAPI(self._transport)
        self.traces = TracesAPI(self._transport)

    @property
    def failure_handling(self) -> str:
        """Configured default guard failure handling."""
        return self._guard_runtime.failure_handling

    def close(self) -> None:
        """Close the underlying HTTP client and release its resources."""
        self._transport.close()

    def __enter__(self) -> "Provon":
        return self

    def __exit__(self, exc_type: Any, exc: Any, traceback: Any) -> None:
        self.close()


class AsyncProvon:
    """Asynchronous client mirroring Provon over httpx.AsyncClient."""

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = DEFAULT_TIMEOUT,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        headers: Optional[Mapping[str, str]] = None,
        failure_handling: str = "throw",
        record_decision: bool = True,
        session_store: Optional[Any] = None,
    ) -> None:
        normalized_base_url, timeout_seconds = _validate_client_options(
            api_key=api_key,
            base_url=base_url,
            timeout=timeout,
            headers=headers,
            failure_handling=failure_handling,
            record_decision=record_decision,
            session_store=session_store,
        )
        self._api_key = api_key
        self._base_url = normalized_base_url
        self._transport = AsyncHttpTransport(
            api_key=api_key,
            base_url=normalized_base_url,
            timeout=timeout_seconds,
            transport=transport,
            headers=headers,
        )
        store = session_store if session_store is not None else MemoryGuardSessionStore()
        self._guard_runtime = AsyncGuardRuntime(
            self._transport,
            failure_handling=failure_handling,
            record_decision=record_decision,
            session_store=store,
        )
        self.guard = AsyncGuardAPI(self, self._guard_runtime)
        self.memories = AsyncMemoriesAPI(self._transport)
        self.traces = AsyncTracesAPI(self._transport)

    @property
    def failure_handling(self) -> str:
        """Configured default guard failure handling."""
        return self._guard_runtime.failure_handling

    async def aclose(self) -> None:
        """Close the underlying async HTTP client."""
        await self._transport.aclose()

    async def __aenter__(self) -> "AsyncProvon":
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, traceback: Any) -> None:
        await self.aclose()
