"""Strict response validation helpers."""

import math
from collections.abc import Mapping
from typing import Any, List, Optional, Sequence, Tuple, Union

from .errors import ProvonError

Number = Union[int, float]


def invalid_response(message: str) -> ProvonError:
    return ProvonError(f"Provon returned an invalid response: {message}.", code="invalid_response")


def expect_record(value: Any, path: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise invalid_response(f"{path} must be an object")
    return value


def expect_string(value: Any, path: str) -> str:
    if not isinstance(value, str):
        raise invalid_response(f"{path} must be a string")
    return value


def expect_nullable_string(value: Any, path: str) -> Optional[str]:
    if value is None:
        return None
    return expect_string(value, path)


def expect_bool(value: Any, path: str) -> bool:
    if not isinstance(value, bool):
        raise invalid_response(f"{path} must be a boolean")
    return value


def expect_number(value: Any, path: str) -> Number:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise invalid_response(f"{path} must be a finite number")
    try:
        finite = math.isfinite(float(value))
    except OverflowError:
        finite = False
    if not finite:
        raise invalid_response(f"{path} must be a finite number")
    return value


def expect_int(value: Any, path: str) -> int:
    number = expect_number(value, path)
    if isinstance(number, float) and (not number.is_integer()):
        raise invalid_response(f"{path} must be an integer")
    return int(number)


def expect_nullable_number(value: Any, path: str) -> Optional[Number]:
    if value is None:
        return None
    return expect_number(value, path)


def expect_array(value: Any, path: str) -> List[Any]:
    if not isinstance(value, list):
        raise invalid_response(f"{path} must be an array")
    return value


def expect_string_array(value: Any, path: str) -> List[str]:
    items = expect_array(value, path)
    return [expect_string(item, f"{path}[{index}]") for index, item in enumerate(items)]


def expect_enum(value: Any, allowed: Sequence[str], path: str) -> str:
    if not isinstance(value, str) or value not in allowed:
        raise invalid_response(f"{path} must be one of: {', '.join(allowed)}")
    return value


def require_field(record: Mapping[str, Any], key: str, path: str) -> Any:
    if key not in record:
        raise invalid_response(f"{path}.{key} is required")
    return record[key]


def require_string(record: Mapping[str, Any], key: str, path: str) -> str:
    return expect_string(require_field(record, key, path), f"{path}.{key}")


def require_nullable_string(record: Mapping[str, Any], key: str, path: str) -> Optional[str]:
    return expect_nullable_string(require_field(record, key, path), f"{path}.{key}")


def require_bool(record: Mapping[str, Any], key: str, path: str) -> bool:
    return expect_bool(require_field(record, key, path), f"{path}.{key}")


def require_number(record: Mapping[str, Any], key: str, path: str) -> Number:
    return expect_number(require_field(record, key, path), f"{path}.{key}")


def require_int(record: Mapping[str, Any], key: str, path: str) -> int:
    return expect_int(require_field(record, key, path), f"{path}.{key}")


def require_nullable_number(record: Mapping[str, Any], key: str, path: str) -> Optional[Number]:
    return expect_nullable_number(require_field(record, key, path), f"{path}.{key}")


def require_enum(record: Mapping[str, Any], key: str, path: str, allowed: Sequence[str]) -> str:
    return expect_enum(require_field(record, key, path), allowed, f"{path}.{key}")


def require_array(record: Mapping[str, Any], key: str, path: str) -> List[Any]:
    return expect_array(require_field(record, key, path), f"{path}.{key}")


def require_string_array(record: Mapping[str, Any], key: str, path: str) -> List[str]:
    return expect_string_array(require_field(record, key, path), f"{path}.{key}")


def optional_string(record: Mapping[str, Any], key: str, path: str) -> Optional[str]:
    if key not in record:
        return None
    return expect_string(record[key], f"{path}.{key}")


def optional_bool(record: Mapping[str, Any], key: str, path: str) -> Optional[bool]:
    if key not in record:
        return None
    return expect_bool(record[key], f"{path}.{key}")


def optional_number(record: Mapping[str, Any], key: str, path: str) -> Optional[Number]:
    if key not in record:
        return None
    return expect_number(record[key], f"{path}.{key}")


def parse_pagination(value: Any, path: str) -> Tuple[int, Optional[str]]:
    record = expect_record(value, path)
    limit = require_int(record, "limit", path)
    next_cursor = require_nullable_string(record, "nextCursor", path)
    return limit, next_cursor
