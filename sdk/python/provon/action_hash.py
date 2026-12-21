"""Stable action hashing shared with the Provon guard server.

The server hashes the pending action as compact JSON with lexicographically
sorted object keys::

    {"arguments": {...}, "kind": "...", "name": "..."}

and returns ``sha256:<hex>``. Clients recompute the same hash locally to verify
that a decision belongs to the action they sent.
"""

import hashlib
import json
import math
from typing import Any, Mapping, Optional, Tuple


def stable_json(value: Any) -> str:
    """Serialize a JSON-like value deterministically.

    Object keys are sorted lexicographically by UTF-16 code units (matching
    JavaScript ``Object.keys(...).sort()``), separators are compact, non-ASCII
    text stays UTF-8, and numbers follow ``JSON.stringify`` formatting:
    integral floats serialize without ``.0`` and non-finite numbers become
    ``null``.
    """
    encoded = _encode(value, in_array=False)
    if encoded is None:
        raise TypeError("value is not JSON serializable")
    return encoded


def action_json(kind: str, name: str, arguments: Any = None) -> str:
    """Return the stable JSON identity of a pending tool action."""
    trimmed_name = name.strip() if isinstance(name, str) else name
    return stable_json(
        {
            "arguments": {} if arguments is None else arguments,
            "kind": kind,
            "name": trimmed_name,
        }
    )


def action_hash(kind: str, name: str, arguments: Any = None) -> str:
    """Return the ``sha256:<hex>`` hash of a pending tool action."""
    digest = hashlib.sha256(action_json(kind, name, arguments).encode("utf-8")).hexdigest()
    return f"sha256:{digest}"


def action_hash_for_tool_call(tool_call: Any) -> Optional[str]:
    """Hash an envelope ``toolCall`` object, or return ``None`` when malformed."""
    if not isinstance(tool_call, Mapping):
        return None
    kind = tool_call.get("kind")
    name = tool_call.get("name")
    if not isinstance(kind, str) or not isinstance(name, str):
        return None
    return action_hash(kind, name, tool_call.get("arguments"))


def _encode(value: Any, *, in_array: bool) -> Optional[str]:
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, int):
        # Match JSON.parse/JSON.stringify: integers are IEEE-754 doubles, and
        # values beyond the double range become non-finite (serialized as null).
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
