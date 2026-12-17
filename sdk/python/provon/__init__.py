"""Provon official Python SDK.

Synchronous client for the Provon guardrail evaluation API.

Example::

    from provon import Provon

    client = Provon(api_key="pvk_...")
    result = client.evaluate_tool_call(
        name="bash",
        conversation_id="conv_...",
        kind="shell",
        arguments={"command": "npm test"},
        delta=[{"role": "user", "content": "Run the test suite"}],
    )
    if result.decision == "deny":
        raise RuntimeError(result.reason)
"""

from ._version import __version__
from .client import DEFAULT_BASE_URL, Provon
from .errors import (
    ProvonAPIError,
    ProvonError,
    ProvonNetworkError,
    ProvonTimeout,
)
from .models import Assessment, EvaluateResult, Failure, Location, Rule

__all__ = [
    "Provon",
    "ProvonError",
    "ProvonAPIError",
    "ProvonTimeout",
    "ProvonNetworkError",
    "EvaluateResult",
    "Assessment",
    "Rule",
    "Location",
    "Failure",
    "DEFAULT_BASE_URL",
    "__version__",
]
