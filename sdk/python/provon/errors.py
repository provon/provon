"""Exception type for the Provon Python SDK."""

from typing import Any, Optional, Tuple


class ProvonError(Exception):
    """Base error raised by every Provon SDK call.

    Attributes:
        code: Stable SDK-level code (lowercase) or a server error code.
        status: HTTP status code for non-2xx responses, otherwise ``None``.
        field: Request field rejected by the server, when reported.
    """

    def __init__(
        self,
        message: str,
        *,
        code: str,
        status: Optional[int] = None,
        field: Optional[str] = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.field = field

    def __repr__(self) -> str:  # pragma: no cover - debugging helper
        return (
            "ProvonError("
            f"code={self.code!r}, status={self.status!r}, "
            f"field={self.field!r}, message={str(self)!r})"
        )


_CALLER_ERROR_CODES = frozenset(
    {"invalid_configuration", "invalid_request", "aborted", "INVALID_GUARD_REQUEST"}
)


def is_caller_error(error: BaseException) -> bool:
    """Whether error is a caller error that bypasses failure handling."""
    return isinstance(error, ProvonError) and error.code in _CALLER_ERROR_CODES


def parse_error_body(body: Any) -> Tuple[Optional[str], Optional[str], Optional[str]]:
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
