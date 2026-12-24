"""HTTP transport for the Provon public API."""

import json
import math
from collections.abc import Mapping
from typing import Any, Dict, List, NamedTuple, Optional, Tuple
from urllib.parse import urlencode

import httpx

from ._version import __version__
from .errors import ProvonError, parse_error_body

DEFAULT_BASE_URL = "https://api.provon.dev"
DEFAULT_TIMEOUT = 8.0

UNSET = object()


class _RequestPlan(NamedTuple):
    method: str
    url: str
    headers: httpx.Headers
    content: Optional[bytes]
    timeout: float


class _TransportBase:
    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        timeout: float,
        headers: Optional[Mapping[str, str]],
    ) -> None:
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._static_headers = (
            {key: str(value) for key, value in headers.items()} if headers is not None else {}
        )
        self._user_agent = f"provon-python/{__version__}"

    def _plan(
        self,
        *,
        method: str,
        path: str,
        query: Optional[Mapping[str, Any]] = None,
        json_body: Any = UNSET,
        bytes_body: Any = UNSET,
        content_type: Optional[str] = None,
        content_encoding: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
        trace_id: Optional[str] = None,
        parent_span_id: Optional[str] = None,
        record_decision: bool = False,
        timeout: Optional[float] = None,
        default_timeout: Optional[float] = None,
    ) -> _RequestPlan:
        effective_timeout = timeout if timeout is not None else default_timeout
        if effective_timeout is None:
            effective_timeout = self._timeout
        if (
            isinstance(effective_timeout, bool)
            or not isinstance(effective_timeout, (int, float))
            or not math.isfinite(float(effective_timeout))
            or effective_timeout <= 0
        ):
            raise ProvonError(
                "timeout must be a positive number of seconds.", code="invalid_request"
            )
        timeout_seconds = float(effective_timeout)

        defaults: Dict[str, str] = {
            "Authorization": f"Bearer {self._api_key}",
            "Accept": "application/json",
            "User-Agent": self._user_agent,
        }
        content: Optional[bytes]
        if json_body is not UNSET:
            defaults["Content-Type"] = content_type or "application/json"
            try:
                content = json.dumps(
                    json_body,
                    ensure_ascii=False,
                    separators=(",", ":"),
                    allow_nan=False,
                ).encode("utf-8")
            except (TypeError, ValueError) as exc:
                raise ProvonError(
                    "Provon could not serialize the request body.", code="invalid_request"
                ) from exc
        elif bytes_body is not UNSET:
            if not isinstance(bytes_body, (bytes, bytearray, memoryview)):
                raise ProvonError("body must be bytes.", code="invalid_request")
            content = bytes(bytes_body)
            defaults["Content-Type"] = content_type or "application/octet-stream"
            if content_encoding and content_encoding != "identity":
                defaults["Content-Encoding"] = content_encoding
        else:
            content = None

        merged = httpx.Headers(defaults)
        for name, value in self._static_headers.items():
            merged[name] = value
        if trace_id:
            merged["x-otel-trace-id"] = str(trace_id)
        if parent_span_id:
            merged["x-otel-parent-span-id"] = str(parent_span_id)
        if headers is not None:
            for name, value in headers.items():
                merged[name] = str(value)
        if record_decision and "x-provon-record-decision" not in merged:
            merged["x-provon-record-decision"] = "1"

        url = f"{self._base_url}{path}"
        if query:
            pairs: List[Tuple[str, str]] = []
            for key, value in query.items():
                if value is None:
                    continue
                if isinstance(value, (list, tuple)):
                    if len(value) == 0:
                        continue
                    pairs.append((key, ",".join(str(item) for item in value)))
                else:
                    pairs.append((key, str(value)))
            if pairs:
                url = f"{url}?{urlencode(pairs)}"
        return _RequestPlan(
            method=method,
            url=url,
            headers=merged,
            content=content,
            timeout=timeout_seconds,
        )

    def _decode(self, response: httpx.Response) -> Any:
        if not response.is_success:
            try:
                body = response.json()
            except ValueError:
                body = None
            code, message, field = parse_error_body(body)
            if not message:
                message = f"Provon request failed with HTTP {response.status_code}."
            if not code:
                code = f"HTTP_{response.status_code}"
            raise ProvonError(
                message,
                code=code,
                status=response.status_code,
                field=field,
            )
        text = response.text
        if not text.strip():
            raise ProvonError(
                "Provon returned an empty response.",
                code="invalid_response",
                status=response.status_code,
            )
        try:
            return json.loads(text, parse_constant=_reject_constant)
        except ValueError as exc:
            raise ProvonError(
                "Provon returned a response that is not valid JSON.",
                code="invalid_response",
                status=response.status_code,
            ) from exc


def _reject_constant(value: str) -> Any:
    raise ValueError(f"invalid JSON constant: {value}")


class HttpTransport(_TransportBase):
    """Synchronous httpx-backed transport."""

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        timeout: float,
        transport: Optional[httpx.BaseTransport] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> None:
        super().__init__(api_key=api_key, base_url=base_url, timeout=timeout, headers=headers)
        self._client = httpx.Client(timeout=timeout, transport=transport)

    def request_json(self, **kwargs: Any) -> Any:
        plan = self._plan(**kwargs)
        try:
            response = self._client.request(
                plan.method,
                plan.url,
                headers=plan.headers,
                content=plan.content,
                timeout=plan.timeout,
            )
        except httpx.TimeoutException as exc:
            raise ProvonError(
                f"Provon request timed out after {plan.timeout:g} seconds.",
                code="timeout",
            ) from exc
        except httpx.TransportError as exc:
            raise ProvonError("Unable to reach the Provon API.", code="network_error") from exc
        except httpx.HTTPError as exc:
            raise ProvonError("Unable to reach the Provon API.", code="network_error") from exc
        return self._decode(response)

    def close(self) -> None:
        self._client.close()


class AsyncHttpTransport(_TransportBase):
    """Asynchronous httpx-backed transport."""

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        timeout: float,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> None:
        super().__init__(api_key=api_key, base_url=base_url, timeout=timeout, headers=headers)
        self._client = httpx.AsyncClient(timeout=timeout, transport=transport)

    async def request_json(self, **kwargs: Any) -> Any:
        plan = self._plan(**kwargs)
        try:
            response = await self._client.request(
                plan.method,
                plan.url,
                headers=plan.headers,
                content=plan.content,
                timeout=plan.timeout,
            )
        except httpx.TimeoutException as exc:
            raise ProvonError(
                f"Provon request timed out after {plan.timeout:g} seconds.",
                code="timeout",
            ) from exc
        except httpx.TransportError as exc:
            raise ProvonError("Unable to reach the Provon API.", code="network_error") from exc
        except httpx.HTTPError as exc:
            raise ProvonError("Unable to reach the Provon API.", code="network_error") from exc
        return self._decode(response)

    async def aclose(self) -> None:
        await self._client.aclose()


def encode_path_segment(value: str) -> str:
    """Encode a path segment like JavaScript encodeURIComponent."""
    from urllib.parse import quote

    return quote(value, safe="-_.!~*'()")
