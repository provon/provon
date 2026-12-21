"""Provon official Python SDK.

Synchronous client and stateful session for the Provon guardrail evaluation
API.

Example::

    from provon import Provon

    client = Provon(api_key="pvk_...", fail_mode="closed")
    decision = client.enforce_tool_call(
        name="bash",
        conversation_id="conv_...",
        kind="shell",
        arguments={"command": "npm test"},
        delta=[{"role": "user", "content": "Run the test suite"}],
    )
    if not decision.allowed:
        raise RuntimeError(decision.reason)
"""

from ._version import __version__
from .action_hash import action_hash
from .async_client import AsyncProvon
from .async_session import AsyncGuardSession
from .client import DEFAULT_BASE_URL, Provon
from .errors import (
    ProvonAPIError,
    ProvonError,
    ProvonNetworkError,
    ProvonTimeout,
)
from .models import (
    Assessment,
    EnforcementResult,
    EvaluateResult,
    Failure,
    Location,
    MemoryContext,
    Rule,
)
from .session import (
    GuardSession,
    GuardSessionState,
    GuardSessionStore,
    InMemoryGuardSessionStore,
)

__all__ = [
    "Provon",
    "AsyncProvon",
    "AsyncGuardSession",
    "ProvonError",
    "ProvonAPIError",
    "ProvonTimeout",
    "ProvonNetworkError",
    "EvaluateResult",
    "EnforcementResult",
    "MemoryContext",
    "Assessment",
    "Rule",
    "Location",
    "Failure",
    "GuardSession",
    "GuardSessionState",
    "GuardSessionStore",
    "InMemoryGuardSessionStore",
    "action_hash",
    "DEFAULT_BASE_URL",
    "__version__",
]
