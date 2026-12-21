"""Typed projections of Provon evaluation responses."""

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional


def _as_dict(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


@dataclass
class Assessment:
    """Model assessment attached to an evaluation.

    ``outcome`` is the assessment-level decision (``allow``/``deny``/``ask``)
    before host policy is applied. It can differ from
    :attr:`EvaluateResult.decision`, for example when the deciding rule uses
    the ``audit`` action and only records the match.
    """

    outcome: Optional[str] = None
    risk_level: Optional[str] = None
    user_authorization: Optional[str] = None
    p_deny: Optional[int] = None
    rationale: Optional[str] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_wire(cls, data: Any) -> "Assessment":
        payload = _as_dict(data)
        p_deny = payload.get("pDeny")
        return cls(
            outcome=payload.get("outcome"),
            risk_level=payload.get("riskLevel"),
            user_authorization=payload.get("userAuthorization"),
            p_deny=p_deny if isinstance(p_deny, int) else None,
            rationale=payload.get("rationale"),
            raw=payload,
        )


@dataclass
class Location:
    """Source location of a matched rule, when the server provides one."""

    path: Optional[str] = None
    start: Optional[int] = None
    end: Optional[int] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_wire(cls, data: Any) -> "Location":
        payload = _as_dict(data)
        start = payload.get("start")
        end = payload.get("end")
        return cls(
            path=payload.get("path") if isinstance(payload.get("path"), str) else None,
            start=start if isinstance(start, int) and not isinstance(start, bool) else None,
            end=end if isinstance(end, int) and not isinstance(end, bool) else None,
            raw=payload,
        )


@dataclass
class Rule:
    """The deterministic rule that produced an evaluation, if any."""

    plugin_id: Optional[str] = None
    policy_id: Optional[str] = None
    action: Optional[str] = None
    direction: Optional[str] = None
    category: Optional[str] = None
    metric: Optional[str] = None
    value: Optional[Any] = None
    limit: Optional[Any] = None
    reason: Optional[str] = None
    location: Optional[Location] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_wire(cls, data: Any) -> "Rule":
        payload = _as_dict(data)
        location = payload.get("location")
        return cls(
            plugin_id=payload.get("pluginId"),
            policy_id=payload.get("policyId"),
            action=payload.get("action"),
            direction=payload.get("direction"),
            category=payload.get("category"),
            metric=payload.get("metric"),
            value=payload.get("value"),
            limit=payload.get("limit"),
            reason=payload.get("reason"),
            location=Location.from_wire(location) if location is not None else None,
            raw=payload,
        )


@dataclass
class Failure:
    """Details of a failed or timed-out evaluation."""

    kind: Optional[str] = None
    retryable: Optional[bool] = None
    message: Optional[str] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_wire(cls, data: Any) -> "Failure":
        payload = _as_dict(data)
        return cls(
            kind=payload.get("kind"),
            retryable=payload.get("retryable")
            if isinstance(payload.get("retryable"), bool)
            else None,
            message=payload.get("message"),
            raw=payload,
        )


@dataclass
class EvaluateResult:
    """Decision returned by ``POST /v1/guard``.

    Python attributes use snake_case while the HTTP wire fields use camelCase.
    :attr:`raw` keeps the complete original JSON payload.
    """

    review_id: Optional[str] = None
    status: Optional[str] = None
    cursor: Optional[str] = None
    decision: Optional[str] = None
    mode: Optional[str] = None
    call_id: Optional[str] = None
    action_hash: Optional[str] = None
    matched: bool = False
    would_block: bool = False
    would_ask: bool = False
    decision_source: Optional[str] = None
    assessment: Optional[Assessment] = None
    rule: Optional[Rule] = None
    reason: Optional[str] = None
    failure: Optional[Failure] = None
    duration_ms: Optional[int] = None
    not_evaluated_reason: Optional[str] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_wire(cls, data: Dict[str, Any]) -> "EvaluateResult":
        assessment = data.get("assessment")
        rule = data.get("rule")
        failure = data.get("failure")
        duration_ms = data.get("durationMs")
        return cls(
            review_id=data.get("evaluationId"),
            status=data.get("status"),
            cursor=data.get("cursor") if isinstance(data.get("cursor"), str) else None,
            decision=data.get("decision"),
            mode=data.get("mode"),
            call_id=data.get("callId"),
            action_hash=data.get("actionHash"),
            matched=data.get("matched") is True,
            would_block=data.get("wouldBlock") is True,
            would_ask=data.get("wouldAsk") is True,
            decision_source=data.get("decisionSource"),
            assessment=Assessment.from_wire(assessment) if assessment is not None else None,
            rule=Rule.from_wire(rule) if rule is not None else None,
            reason=data.get("reason"),
            failure=Failure.from_wire(failure) if failure is not None else None,
            duration_ms=duration_ms if isinstance(duration_ms, int) else None,
            not_evaluated_reason=data.get("notEvaluatedReason"),
            raw=data,
        )

    @property
    def allowed(self) -> bool:
        """Whether the action was evaluated and allowed.

        Requires both ``status == "completed"`` and ``decision == "allow"``:
        ``not_evaluated``, ``failed``, ``timed_out``, and ``aborted`` responses
        never count as allowed even when the decision field says ``allow``.
        """
        return self.status == "completed" and self.decision == "allow"

    @property
    def denied(self) -> bool:
        """Whether the projected decision is ``deny``."""
        return self.decision == "deny"

    @property
    def requires_confirmation(self) -> bool:
        """Whether the projected decision is ``ask``."""
        return self.decision == "ask"


@dataclass
class EnforcementResult:
    """Final decision after fail-mode and confirmation policy are applied.

    :class:`EvaluateResult` mirrors the server response; ``EnforcementResult``
    is the outcome a host acts on. ``failed`` records that evaluation did not
    complete cleanly (transport failure, ``401``/``403``/``413``,
    ``not_evaluated``, or a failed/timed-out/aborted review) even when the
    final decision is ``allow`` under fail-open mode.
    """

    decision: str
    reason: Optional[str] = None
    failed: bool = False
    status: Optional[str] = None
    result: Optional[EvaluateResult] = None
    error: Optional[BaseException] = None

    @property
    def allowed(self) -> bool:
        """Whether the final decision permits the tool call to run."""
        return self.decision == "allow"

    @property
    def denied(self) -> bool:
        """Whether the final decision blocks the tool call."""
        return self.decision == "deny"


@dataclass
class MemoryContext:
    """Bounded project memory context for session-start or per-prompt injection."""

    context: Optional[str] = None
    memories: List[Dict[str, Any]] = field(default_factory=list)
    raw: Dict[str, Any] = field(default_factory=dict)
