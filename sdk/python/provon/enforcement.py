"""Guard verdict classification and failure handling."""

import math
from typing import Any, Optional, Tuple

from .action_hash import action_hash
from .errors import ProvonError, is_caller_error
from .types import GuardEnforcementError, GuardEvaluation, GuardVerdict

ACTION_HASH_MISMATCH_CODE = "action_hash_mismatch"
ACTION_HASH_UNVERIFIABLE_CODE = "action_hash_unverifiable"
REASON_HASH_MISMATCH = "Provon guard returned a decision for a different action."
REASON_HASH_UNVERIFIABLE = "Provon guard could not verify the reviewed action."
REASON_NOT_EVALUATED = "Guardrail evaluation did not run."
REASON_ASK_DENIED = "Confirmation required before running this tool call."
REASON_TOO_LARGE = "Tool call is too large for guardrail evaluation."
FAILURE_STATUS_FALLBACK = "Provon request failed with HTTP 413."

FAILURE_HANDLINGS = ("throw", "open", "closed")
ASK_POLICIES = ("deny", "return")


def resolve_guard_options(
    *,
    on_failure: Optional[str],
    on_ask: Optional[str],
    default_on_failure: str,
    timeout: Optional[float] = None,
    project_id: Optional[str] = None,
) -> Tuple[str, str]:
    resolved_on_ask = "deny" if on_ask is None else on_ask
    if resolved_on_ask not in ASK_POLICIES:
        raise ProvonError("on_ask must be 'deny' or 'return'.", code="invalid_request")
    resolved_on_failure = default_on_failure if on_failure is None else on_failure
    if resolved_on_failure not in FAILURE_HANDLINGS:
        raise ProvonError(
            "on_failure must be 'throw', 'open' or 'closed'.", code="invalid_request"
        )
    if timeout is not None:
        if (
            isinstance(timeout, bool)
            or not isinstance(timeout, (int, float))
            or not math.isfinite(float(timeout))
            or timeout <= 0
        ):
            raise ProvonError(
                "timeout must be a positive number of seconds.", code="invalid_request"
            )
    if project_id is not None and (not isinstance(project_id, str) or project_id == ""):
        raise ProvonError("project_id must be a non-empty string.", code="invalid_request")
    return resolved_on_failure, resolved_on_ask


def _denied_for_hash(code: str, reason: str) -> GuardVerdict:
    return GuardVerdict(
        decision="deny",
        allowed=False,
        failed=True,
        reason=reason,
        evaluation=None,
        error=GuardEnforcementError(code=code, message=reason),
    )


def classify_guard_evaluation(
    evaluation: GuardEvaluation,
    tool_call: Tuple[str, str, Any],
    *,
    on_failure: str,
    on_ask: str,
) -> GuardVerdict:
    """Map a hash-verified guard evaluation onto the final host verdict."""
    kind, name, arguments = tool_call
    try:
        expected = action_hash(kind, name, arguments)
    except Exception:
        return _denied_for_hash(ACTION_HASH_UNVERIFIABLE_CODE, REASON_HASH_UNVERIFIABLE)
    if not evaluation.action_hash or evaluation.action_hash != expected:
        return _denied_for_hash(ACTION_HASH_MISMATCH_CODE, REASON_HASH_MISMATCH)

    decision = evaluation.decision
    reason = evaluation.reason
    failed = False

    if evaluation.status == "not_evaluated":
        failed = True
        if on_failure == "closed":
            decision = "deny"
            if reason is None:
                reason = REASON_NOT_EVALUATED
    elif evaluation.status in ("failed", "timed_out", "aborted"):
        failed = True
        if reason is None and evaluation.failure is not None:
            reason = evaluation.failure.message

    if decision == "ask" and on_ask != "return":
        decision = "deny"
        if reason is None:
            reason = REASON_ASK_DENIED

    return GuardVerdict(
        decision=decision,
        allowed=decision == "allow",
        failed=failed,
        reason=reason,
        evaluation=evaluation,
        error=None,
    )


def classify_guard_error(error: ProvonError, handling: str) -> GuardVerdict:
    """Map a request failure through open/closed; 401/403/413 always deny."""
    info = GuardEnforcementError(code=error.code, message=str(error), status=error.status)

    def denied(reason: Optional[str]) -> GuardVerdict:
        return GuardVerdict(
            decision="deny",
            allowed=False,
            failed=True,
            reason=reason,
            evaluation=None,
            error=info,
        )

    if error.status in (401, 403):
        return denied(str(error))
    if error.status == 413:
        message = str(error)
        reason = REASON_TOO_LARGE if not message or message == FAILURE_STATUS_FALLBACK else message
        return denied(reason)
    if handling == "closed":
        message = str(error)
        return denied(message if message else None)
    return GuardVerdict(
        decision="allow",
        allowed=True,
        failed=True,
        reason=None,
        evaluation=None,
        error=info,
    )


def handle_guard_failure(error: BaseException, handling: str) -> GuardVerdict:
    """Apply on_failure. Caller errors and throw always raise."""
    if not isinstance(error, ProvonError):
        original = error
        message = str(original) or original.__class__.__name__
        error = ProvonError(message, code="network_error")
        error.__cause__ = original
    if is_caller_error(error):
        raise error
    if handling == "throw":
        raise error
    return classify_guard_error(error, handling)


def is_cursor_rejection(error: BaseException) -> bool:
    return (
        isinstance(error, ProvonError)
        and error.status == 400
        and error.code == "INVALID_GUARD_REQUEST"
        and error.field == "cursor"
    )
