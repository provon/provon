import { guardrailDecisionDetail } from '@provon/guardrails/decision';
import type {
  GuardrailAssessment,
  GuardrailCheckRecord,
  GuardrailDecision,
  GuardrailFailureDecision,
} from '@provon/guardrails/types';

/**
 * Resolved project posture exposed on the agent-hook wire contract. The
 * project-wide audit/enforce switch was removed; per-rule `action` carries
 * audit vs enforcement. `off` means no enabled rule participates.
 */
export type GuardrailEvaluationMode = 'off' | 'enforce';

/**
 * Projects rule decisions onto the agent-hook decision contract.
 *
 * This is the only place that turns `audit`/`block`/`transform`/`ask` rule
 * actions into a host action, so audit mode, shadow rules and the ask path
 * cannot drift apart. Assessment is reported separately from the decision: in
 * audit mode a deny assessment still returns `decision=allow` with
 * `would_block=true`.
 */

export type GuardrailEvaluationStatus =
  | 'completed'
  | 'not_evaluated'
  | 'failed'
  | 'timed_out'
  | 'aborted';

export type ToolCallDecision = 'allow' | 'deny' | 'ask';

export type GuardrailEvaluationFailureKind =
  | 'timeout'
  | 'unavailable'
  | 'parse'
  | 'budget'
  | 'cancelled';

export type GuardrailEvaluationNotEvaluatedReason =
  | 'missing_transcript'
  | 'missing_user_instruction'
  | 'missing_root_instruction'
  | 'no_applicable_rule';

export interface GuardrailEvaluationFailure {
  kind: GuardrailEvaluationFailureKind;
  message: string;
}

export interface GuardrailEvaluationRuleDetail {
  plugin_id: string;
  policy_id?: string;
  action: string;
  direction: 'output';
  category?: string;
  metric?: string;
  value?: number;
  limit?: number;
  reason?: string;
  location?: { path: string; start?: number; end?: number };
}

export interface GuardrailEvaluationAssessment {
  outcome: GuardrailAssessment['outcome'];
  risk_level: GuardrailAssessment['riskLevel'];
  user_authorization: GuardrailAssessment['userAuthorization'];
  p_deny: number;
  rationale: string;
}

export interface GuardrailEvaluationResponseBody {
  review_id: string;
  status: GuardrailEvaluationStatus;
  decision: ToolCallDecision;
  mode: GuardrailEvaluationMode;
  call_id: string;
  action_hash: string;
  matched: boolean;
  would_block: boolean;
  would_ask: boolean;
  decision_source: 'rule' | 'model' | 'fallback' | 'none';
  assessment: GuardrailEvaluationAssessment | null;
  rule: GuardrailEvaluationRuleDetail | null;
  reason: string | null;
  failure: {
    kind: GuardrailEvaluationFailureKind;
    retryable: boolean;
    message: string;
  } | null;
  duration_ms: number;
  not_evaluated_reason?: GuardrailEvaluationNotEvaluatedReason;
}

export interface ToolCallDecisionInput {
  mode: GuardrailEvaluationMode;
  reviewId: string;
  callId: string;
  actionHash: string;
  durationMs: number;
  decisions: readonly GuardrailDecision[];
  checks: readonly GuardrailCheckRecord[];
  failure: GuardrailEvaluationFailure | null;
  /** Project policy for a review that never produced a decision. */
  onEvaluationFailure: GuardrailFailureDecision;
  timedOut?: boolean;
  aborted?: boolean;
}

const RETRYABLE_FAILURES: ReadonlySet<GuardrailEvaluationFailureKind> = new Set([
  'timeout',
  'unavailable',
]);

export function toolCallDecision(input: ToolCallDecisionInput): GuardrailEvaluationResponseBody {
  const base = {
    review_id: input.reviewId,
    mode: input.mode,
    call_id: input.callId,
    action_hash: input.actionHash,
    duration_ms: input.durationMs,
  };

  if (input.aborted) {
    return failureBody(base, {
      status: 'aborted',
      failure: { kind: 'cancelled', message: 'The caller cancelled the review.' },
      decision: input.onEvaluationFailure,
    });
  }
  if (input.failure) {
    return failureBody(base, {
      status: input.timedOut ? 'timed_out' : 'failed',
      failure: input.timedOut ? { ...input.failure, kind: 'timeout' } : input.failure,
      decision: input.onEvaluationFailure,
    });
  }

  const assessmentDecision = input.decisions.find((decision) => decision.assessment);
  const blocking = input.decisions.find((decision) => decision.action === 'block') ?? null;
  // A rewrite cannot be applied before a tool runs, so it needs confirmation.
  const asking =
    input.decisions.find((decision) => decision.action === 'ask') ??
    input.decisions.find((decision) => decision.action === 'transform') ??
    null;
  // An audit-action rule reports `audit` with a `wouldAction`, so the deciding
  // decision is the first one even when it changed nothing.
  const deciding = blocking ?? asking ?? input.decisions[0] ?? null;
  const wouldBlock = input.decisions.some(
    (decision) => decision.action === 'block' || decision.wouldAction === 'block',
  );
  const wouldAsk = input.decisions.some(
    (decision) =>
      decision.action === 'ask' ||
      decision.action === 'transform' ||
      decision.wouldAction === 'ask' ||
      decision.wouldAction === 'transform',
  );
  const matched = input.decisions.length > 0;
  // Per-rule audit outcomes never deny; the reason text narrates what the
  // rule would have done.
  const auditOnly = deciding?.action === 'audit';
  const decision: ToolCallDecision = blocking ? 'deny' : asking ? 'ask' : 'allow';

  // The deadline can fire while a model rule catches the AbortError and
  // resolves with a degraded result (or an empty allow). In that case there is
  // no block/ask verdict to honor, so the project failure policy must decide
  // instead of projecting a successful allow and dropping the timeout.
  if (input.timedOut && !blocking && !asking) {
    return failureBody(base, {
      status: 'timed_out',
      failure: { kind: 'timeout', message: 'Guardrail review exceeded the deadline.' },
      decision: input.onEvaluationFailure,
    });
  }

  const notEvaluated =
    input.mode !== 'off' && input.decisions.length === 0
      ? resolveNotEvaluatedReason(input.checks)
      : null;

  return {
    ...base,
    status: notEvaluated ? 'not_evaluated' : 'completed',
    decision,
    matched,
    would_block: wouldBlock,
    would_ask: wouldAsk,
    decision_source: deciding ? decisionSource(deciding) : 'none',
    assessment: assessmentDecision?.assessment
      ? assessmentBody(assessmentDecision.assessment)
      : null,
    rule: deciding ? ruleDetail(deciding, input.checks) : null,
    reason: deciding ? decisionReason(deciding, decision, auditOnly) : null,
    failure: null,
    ...(notEvaluated ? { not_evaluated_reason: notEvaluated } : {}),
  };
}

function failureBody(
  base: Pick<
    GuardrailEvaluationResponseBody,
    'review_id' | 'mode' | 'call_id' | 'action_hash' | 'duration_ms'
  >,
  input: {
    status: GuardrailEvaluationStatus;
    failure: { kind: GuardrailEvaluationFailureKind; message: string };
    decision: GuardrailFailureDecision;
  },
): GuardrailEvaluationResponseBody {
  return {
    ...base,
    status: input.status,
    decision: input.decision,
    matched: false,
    would_block: false,
    would_ask: false,
    decision_source: 'fallback',
    assessment: null,
    rule: null,
    reason: input.failure.message,
    failure: {
      kind: input.failure.kind,
      retryable: RETRYABLE_FAILURES.has(input.failure.kind),
      message: input.failure.message,
    },
  };
}

function resolveNotEvaluatedReason(
  checks: readonly GuardrailCheckRecord[],
): GuardrailEvaluationNotEvaluatedReason | null {
  const authorization = checks.find(
    (check) =>
      check.pluginId === 'provon.guard.action-authorization' && check.status === 'not_evaluated',
  );
  const reason = authorization?.reason;
  if (
    reason === 'missing_transcript' ||
    reason === 'missing_user_instruction' ||
    reason === 'missing_root_instruction'
  )
    return reason;
  return checks.length > 0 ? null : 'no_applicable_rule';
}

/** A fixed rule decision is not a model verdict even when it carries an assessment. */
function decisionSource(decision: GuardrailDecision): 'rule' | 'model' {
  return decision.assessment?.source === 'policy' ? 'rule' : decision.assessment ? 'model' : 'rule';
}

function assessmentBody(assessment: GuardrailAssessment): GuardrailEvaluationAssessment {
  return {
    outcome: assessment.outcome,
    risk_level: assessment.riskLevel,
    user_authorization: assessment.userAuthorization,
    p_deny: assessment.pDeny,
    rationale: assessment.rationale,
  };
}

function ruleDetail(
  decision: GuardrailDecision,
  checks: readonly GuardrailCheckRecord[],
): GuardrailEvaluationRuleDetail {
  const detail = guardrailDecisionDetail(decision);
  const policyId = checks.find((check) => check.pluginId === detail.pluginId)?.policyId;
  return {
    plugin_id: detail.pluginId,
    ...(policyId ? { policy_id: policyId } : {}),
    action: detail.action,
    direction: 'output',
    ...(detail.category ? { category: detail.category } : {}),
    ...(detail.metric ? { metric: detail.metric } : {}),
    ...(detail.value !== undefined ? { value: detail.value } : {}),
    ...(detail.limit !== undefined ? { limit: detail.limit } : {}),
    ...(detail.reason ? { reason: detail.reason } : {}),
    ...(detail.location ? { location: detail.location } : {}),
  };
}

const MAX_REASON_LENGTH = 240;

/**
 * Client-safe explanation. It carries fixed labels and bounded assessment
 * facts only — never matched text, arguments, or model rationale.
 */
function decisionReason(
  decision: GuardrailDecision,
  decisionAction: ToolCallDecision,
  auditOnly: boolean,
): string {
  const assessment = decision.assessment;
  if (assessment) {
    const facts = `risk: ${assessment.riskLevel}, authorization: ${assessment.userAuthorization}`;
    const intended =
      decision.wouldAction === 'block' || decision.action === 'block'
        ? 'deny this tool call'
        : 'require confirmation';
    if (auditOnly || decisionAction === 'allow')
      return bound(`Audit only: action authorization would ${intended} (${facts}).`);
    return decisionAction === 'deny'
      ? bound(`Action is not authorized by the user's instructions (${facts}).`)
      : bound(`Action authorization requires confirmation (${facts}).`);
  }
  const label = decision.pluginId.replace(/^provon\.guard\./, '');
  const detail = guardrailDecisionDetail(decision).reason;
  const suffix = detail ? ` (${detail})` : '';
  if (auditOnly || decisionAction === 'allow') {
    const intended =
      decision.wouldAction === 'block' || decision.action === 'block'
        ? 'would block this tool call'
        : decision.wouldAction === 'transform' || decision.action === 'transform'
          ? 'would require a rewritten tool call'
          : 'would require confirmation';
    return bound(`Audit only: ${label} ${intended}${suffix}.`);
  }
  if (decision.action === 'ask')
    return bound(`${label} requires confirmation before this tool call${suffix}.`);
  if (decision.action === 'transform')
    return bound(
      `${label} requires a rewritten tool call, which this boundary cannot apply before execution${suffix}.`,
    );
  return bound(`Tool call blocked by Provon guardrail ${label}${suffix}.`);
}

function bound(reason: string): string {
  return reason.slice(0, MAX_REASON_LENGTH);
}
