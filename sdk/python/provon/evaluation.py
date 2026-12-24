"""Strict parsing for POST /v1/guard responses."""

from typing import Any, Optional

from .parse import (
    expect_enum,
    expect_record,
    optional_number,
    optional_string,
    require_bool,
    require_enum,
    require_field,
    require_nullable_string,
    require_number,
    require_string,
)
from .types import (
    Assessment,
    EvaluationFailure,
    GuardEvaluation,
    RuleDetail,
    RuleLocation,
)

EVALUATION_STATUSES = ("completed", "not_evaluated", "failed", "timed_out", "aborted")
DECISIONS = ("allow", "deny", "ask")
DECISION_SOURCES = ("rule", "model", "fallback", "none")
GUARDRAIL_MODES = ("off", "enforce")
ASSESSMENT_OUTCOMES = ("allow", "deny", "ask")
RISK_LEVELS = ("low", "medium", "high", "critical")
USER_AUTHORIZATIONS = ("unknown", "low", "medium", "high")
FAILURE_KINDS = ("timeout", "unavailable", "parse", "budget", "cancelled")
NOT_EVALUATED_REASONS = (
    "missing_transcript",
    "missing_user_instruction",
    "missing_root_instruction",
    "no_applicable_rule",
)


def _parse_assessment(value: Any) -> Assessment:
    record = expect_record(value, "response.assessment")
    return Assessment(
        outcome=require_enum(record, "outcome", "response.assessment", ASSESSMENT_OUTCOMES),
        risk_level=require_enum(record, "riskLevel", "response.assessment", RISK_LEVELS),
        user_authorization=require_enum(
            record, "userAuthorization", "response.assessment", USER_AUTHORIZATIONS
        ),
        p_deny=require_number(record, "pDeny", "response.assessment"),
        rationale=require_string(record, "rationale", "response.assessment"),
    )


def _parse_location(value: Any) -> RuleLocation:
    record = expect_record(value, "response.rule.location")
    return RuleLocation(
        path=require_string(record, "path", "response.rule.location"),
        start=optional_number(record, "start", "response.rule.location"),
        end=optional_number(record, "end", "response.rule.location"),
    )


def _parse_rule(value: Any) -> RuleDetail:
    record = expect_record(value, "response.rule")
    rule = RuleDetail(
        plugin_id=require_string(record, "pluginId", "response.rule"),
        action=require_string(record, "action", "response.rule"),
        direction=require_enum(record, "direction", "response.rule", ("output",)),
        policy_id=optional_string(record, "policyId", "response.rule"),
        category=optional_string(record, "category", "response.rule"),
        metric=optional_string(record, "metric", "response.rule"),
        value=optional_number(record, "value", "response.rule"),
        limit=optional_number(record, "limit", "response.rule"),
        reason=optional_string(record, "reason", "response.rule"),
    )
    location_value = record.get("location")
    if location_value is not None:
        rule.location = _parse_location(location_value)
    return rule


def _parse_failure(value: Any) -> EvaluationFailure:
    record = expect_record(value, "response.failure")
    return EvaluationFailure(
        kind=require_enum(record, "kind", "response.failure", FAILURE_KINDS),
        retryable=require_bool(record, "retryable", "response.failure"),
        message=require_string(record, "message", "response.failure"),
    )


def parse_evaluation(value: Any) -> GuardEvaluation:
    """Strictly validate and project the POST /v1/guard response body."""
    record = expect_record(value, "response")
    status = require_enum(record, "status", "response", EVALUATION_STATUSES)
    decision = require_enum(record, "decision", "response", DECISIONS)

    assessment_value = require_field(record, "assessment", "response")
    assessment = None if assessment_value is None else _parse_assessment(assessment_value)
    rule_value = require_field(record, "rule", "response")
    rule = None if rule_value is None else _parse_rule(rule_value)
    failure_value = require_field(record, "failure", "response")
    failure = None if failure_value is None else _parse_failure(failure_value)

    not_evaluated_reason: Optional[str] = None
    if "notEvaluatedReason" in record:
        not_evaluated_reason = expect_enum(
            record["notEvaluatedReason"],
            NOT_EVALUATED_REASONS,
            "response.notEvaluatedReason",
        )

    return GuardEvaluation(
        evaluation_id=require_string(record, "evaluationId", "response"),
        status=status,
        cursor=require_nullable_string(record, "cursor", "response"),
        decision=decision,
        allowed=status == "completed" and decision == "allow",
        mode=require_enum(record, "mode", "response", GUARDRAIL_MODES),
        call_id=require_string(record, "callId", "response"),
        action_hash=require_string(record, "actionHash", "response"),
        matched=require_bool(record, "matched", "response"),
        would_block=require_bool(record, "wouldBlock", "response"),
        would_ask=require_bool(record, "wouldAsk", "response"),
        decision_source=require_enum(record, "decisionSource", "response", DECISION_SOURCES),
        assessment=assessment,
        rule=rule,
        reason=require_nullable_string(record, "reason", "response"),
        failure=failure,
        duration_ms=require_number(record, "durationMs", "response"),
        not_evaluated_reason=not_evaluated_reason,
    )
