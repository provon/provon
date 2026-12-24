"""Stable action hashing shared with the Provon guard server.

The server hashes the pending action as compact JSON with lexicographically
sorted object keys::

    {"arguments": {...}, "kind": "...", "name": "..."}

and returns ``sha256:<hex>``. Clients recompute the same hash locally to verify
that a decision belongs to the action they sent.
"""

import hashlib
from typing import Any

from .json import stringify_json


def action_hash(kind: str, name: str, arguments: Any = None) -> str:
    """Return the ``sha256:<hex>`` hash of a pending tool action."""
    trimmed_name = name.strip() if isinstance(name, str) else name
    payload = {
        "arguments": {} if arguments is None else arguments,
        "kind": kind,
        "name": trimmed_name,
    }
    digest = hashlib.sha256(stringify_json(payload).encode("utf-8")).hexdigest()
    return f"sha256:{digest}"
