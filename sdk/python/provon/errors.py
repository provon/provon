"""Exception hierarchy for the Provon Python SDK."""

from typing import Any, Optional


class ProvonError(Exception):
    """Base class for every error raised by the Provon SDK."""


class ProvonAPIError(ProvonError):
    """Raised when the Provon API responds with a non-2xx status code.

    Attributes:
        status_code: HTTP status code returned by the API.
        code: Machine-readable error code (for example ``INVALID_REQUEST``),
            when the response body provides one.
        message: Human-readable error message.
        field: Name of the request field that failed validation, when known.
    """

    def __init__(
        self,
        status_code: int,
        message: str,
        code: Optional[str] = None,
        field: Optional[str] = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.field = field

    def __repr__(self) -> str:  # pragma: no cover - debugging helper
        return (
            "ProvonAPIError("
            f"status_code={self.status_code!r}, code={self.code!r}, "
            f"field={self.field!r}, message={str(self)!r})"
        )


class ProvonTimeout(ProvonError):
    """Raised when a request to the Provon API times out."""


class ProvonNetworkError(ProvonError):
    """Raised when a request cannot reach the Provon API.

    This covers connection failures and other transport-level errors that are
    not timeouts.
    """


def parse_error_body(body: Any) -> tuple[Optional[str], Optional[str], Optional[str]]:
    """Extract ``(code, message, field)`` from an API error body.

    Supports the canonical ``{"error": {"code", "message", "details":
    {"field"}}}`` shape as well as the flat ``{"code", "message"}`` shape.
    """
    if not isinstance(body, dict):
        return None, None, None

    code: Optional[str] = None
    message: Optional[str] = None
    field: Optional[str] = None

    error = body.get("error")
    if isinstance(error, dict):
        raw_code = error.get("code")
        if isinstance(raw_code, str):
            code = raw_code
        raw_message = error.get("message")
        if isinstance(raw_message, str):
            message = raw_message
        raw_field = error.get("field")
        if isinstance(raw_field, str):
            field = raw_field
        details = error.get("details")
        if isinstance(details, dict):
            details_field = details.get("field")
            if field is None and isinstance(details_field, str):
                field = details_field
    elif isinstance(error, str):
        message = error

    if code is None:
        raw_code = body.get("code")
        if isinstance(raw_code, str):
            code = raw_code
    if message is None:
        raw_message = body.get("message")
        if isinstance(raw_message, str):
            message = raw_message
    if field is None:
        raw_field = body.get("field")
        if isinstance(raw_field, str):
            field = raw_field

    return code, message, field
