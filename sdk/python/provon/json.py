"""Strict JSON normalization and deterministic serialization."""

import json
import math
from collections.abc import Mapping
from typing import Any, List, Optional, Tuple

from .errors import ProvonError

_UNSET = object()


def _invalid_json_input(path: str, message: str) -> ProvonError:
    return ProvonError(f"{path} {message}.", code="invalid_request")


def normalize_json(value: Any, path: str = "value") -> Any:
    """Validate and copy a value into plain JSON types.

    Only ``None``, ``bool``, finite numbers, strings, arrays, and string-keyed
    mappings are accepted. ``datetime``, ``set``, ``bytes``, ``NaN``/``Inf``,
    non-string keys, and cyclic values raise ``invalid_request``.
    """
    normalized = _normalize_value(value, path, False, set())
    if normalized is _UNSET:
        raise _invalid_json_input(path, "must be a JSON value")
    return normalized


def _normalize_value(
    value: Any,
    path: str,
    in_array: bool,
    ancestors: set,
) -> Any:
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, int):
        try:
            float(value)
        except OverflowError as exc:
            raise _invalid_json_input(path, "must be a finite number") from exc
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise _invalid_json_input(path, "must be a finite number")
        return 0 if value == 0 else value
    if isinstance(value, (list, tuple)):
        if id(value) in ancestors:
            raise _invalid_json_input(path, "contains a circular reference")
        ancestors.add(id(value))
        try:
            result: List[Any] = []
            for index, item in enumerate(value):
                normalized = _normalize_value(item, f"{path}[{index}]", True, ancestors)
                if normalized is _UNSET:
                    raise _invalid_json_input(f"{path}[{index}]", "must be a JSON value")
                result.append(normalized)
            return result
        finally:
            ancestors.discard(id(value))
    if isinstance(value, Mapping):
        if id(value) in ancestors:
            raise _invalid_json_input(path, "contains a circular reference")
        ancestors.add(id(value))
        try:
            result_mapping = {}
            for key, item in value.items():
                if not isinstance(key, str):
                    raise _invalid_json_input(path, "object keys must be strings")
                normalized = _normalize_value(item, f"{path}.{key}", False, ancestors)
                if normalized is not _UNSET:
                    result_mapping[key] = normalized
            return result_mapping
        finally:
            ancestors.discard(id(value))
    if value is _UNSET and not in_array:
        return _UNSET
    raise _invalid_json_input(path, f"is not JSON serializable ({type(value).__name__})")


def stringify_json(value: Any) -> str:
    """Serialize JSON deterministically like JavaScript ``JSON.stringify``.

    Object keys are sorted by UTF-16 code units, separators are compact, and
    numbers follow ``JSON.stringify`` formatting.
    """
    encoded = _encode(value, in_array=False)
    if encoded is None:
        raise TypeError("value is not JSON serializable")
    return encoded


def _encode(value: Any, *, in_array: bool) -> Optional[str]:
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, int):
        try:
            return _encode_float(float(value))
        except OverflowError:
            return "null"
    if isinstance(value, float):
        return _encode_float(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, (list, tuple)):
        items = (_encode(item, in_array=True) or "null" for item in value)
        return "[" + ",".join(items) + "]"
    if isinstance(value, Mapping):
        keys = sorted(value.keys(), key=lambda key: _utf16_key(str(key)))
        parts = []
        for key in keys:
            key_text = key if isinstance(key, str) else str(key)
            child = _encode(value[key], in_array=False)
            if child is None:
                continue
            parts.append(f"{json.dumps(key_text, ensure_ascii=False)}:{child}")
        return "{" + ",".join(parts) + "}"
    return "null" if in_array else None


def _utf16_key(value: str) -> bytes:
    return value.encode("utf-16-be", "surrogatepass")


def _encode_float(value: float) -> str:
    if math.isnan(value) or math.isinf(value):
        return "null"
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    digits, power = _shortest_decimal(-value if value < 0 else value)
    k = len(digits)
    n = k + power
    if k <= n <= 21:
        text = digits + "0" * (n - k)
    elif 0 < n <= 21:
        text = f"{digits[:n]}.{digits[n:]}"
    elif -6 < n <= 0:
        text = "0." + "0" * (-n) + digits
    else:
        mantissa = digits[0] if k == 1 else f"{digits[0]}.{digits[1:]}"
        exponent = n - 1
        exponent_sign = "+" if exponent >= 0 else "-"
        text = f"{mantissa}e{exponent_sign}{abs(exponent)}"
    return sign + text


def _shortest_decimal(value: float) -> Tuple[str, int]:
    text = repr(value).lower()
    if "e" in text:
        mantissa, exponent_text = text.split("e", 1)
        exponent = int(exponent_text)
    else:
        mantissa, exponent = text, 0
    if "." in mantissa:
        int_part, frac_part = mantissa.split(".", 1)
    else:
        int_part, frac_part = mantissa, ""
    digits = (int_part + frac_part).lstrip("0")
    if not digits:
        return "0", 0
    power = exponent - len(frac_part)
    while len(digits) > 1 and digits.endswith("0"):
        digits = digits[:-1]
        power += 1
    return digits, power
