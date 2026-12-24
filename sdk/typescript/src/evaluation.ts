import {
  expectBoolean,
  expectEnum,
  expectFiniteNumber,
  expectNullableString,
  expectRecord,
  expectString,
  optionalEnum,
  optionalFiniteNumber,
  optionalString,
} from './parse.js';
import type {
  Assessment,
  EvaluationFailure,
  GuardEvaluation,
  RuleDetail,
  RuleLocation,
} from './types.js';

const EVALUATION_STATUSES = [
  'completed',
  'not_evaluated',
  'failed',
  'timed_out',
  'aborted',
] as const;
const DECISIONS = ['allow', 'deny', 'ask'] as const;
const DECISION_SOURCES = ['rule', 'model', 'fallback', 'none'] as const;
const GUARDRAIL_MODES = ['off', 'enforce'] as const;
const ASSESSMENT_OUTCOMES = ['allow', 'deny', 'ask'] as const;
const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
const USER_AUTHORIZATIONS = ['unknown', 'low', 'medium', 'high'] as const;
const FAILURE_KINDS = ['timeout', 'unavailable', 'parse', 'budget', 'cancelled'] as const;
const NOT_EVALUATED_REASONS = [
  'missing_transcript',
  'missing_user_instruction',
  'missing_root_instruction',
  'no_applicable_rule',
] as const;

function parseAssessment(value: unknown): Assessment {
  const raw = expectRecord(value, 'response.assessment');
  return {
    outcome: expectEnum(raw.outcome, ASSESSMENT_OUTCOMES, 'response.assessment.outcome'),
    riskLevel: expectEnum(raw.riskLevel, RISK_LEVELS, 'response.assessment.riskLevel'),
    userAuthorization: expectEnum(
      raw.userAuthorization,
      USER_AUTHORIZATIONS,
      'response.assessment.userAuthorization',
    ),
    pDeny: expectFiniteNumber(raw.pDeny, 'response.assessment.pDeny'),
    rationale: expectString(raw.rationale, 'response.assessment.rationale'),
  };
}

function parseLocation(value: unknown, path: string): RuleLocation {
  const raw = expectRecord(value, path);
  const location: RuleLocation = { path: expectString(raw.path, `${path}.path`) };
  const start = optionalFiniteNumber(raw, 'start', path);
  if (start !== undefined) location.start = start;
  const end = optionalFiniteNumber(raw, 'end', path);
  if (end !== undefined) location.end = end;
  return location;
}

function parseRule(value: unknown): RuleDetail {
  const raw = expectRecord(value, 'response.rule');
  const rule: RuleDetail = {
    pluginId: expectString(raw.pluginId, 'response.rule.pluginId'),
    action: expectString(raw.action, 'response.rule.action'),
    direction: expectEnum(raw.direction, ['output'] as const, 'response.rule.direction'),
  };
  const policyId = optionalString(raw, 'policyId', 'response.rule');
  if (policyId !== undefined) rule.policyId = policyId;
  const category = optionalString(raw, 'category', 'response.rule');
  if (category !== undefined) rule.category = category;
  const metric = optionalString(raw, 'metric', 'response.rule');
  if (metric !== undefined) rule.metric = metric;
  const valueNumber = optionalFiniteNumber(raw, 'value', 'response.rule');
  if (valueNumber !== undefined) rule.value = valueNumber;
  const limit = optionalFiniteNumber(raw, 'limit', 'response.rule');
  if (limit !== undefined) rule.limit = limit;
  const reason = optionalString(raw, 'reason', 'response.rule');
  if (reason !== undefined) rule.reason = reason;
  if (raw.location !== undefined && raw.location !== null) {
    rule.location = parseLocation(raw.location, 'response.rule.location');
  }
  return rule;
}

function parseFailure(value: unknown): EvaluationFailure {
  const raw = expectRecord(value, 'response.failure');
  return {
    kind: expectEnum(raw.kind, FAILURE_KINDS, 'response.failure.kind'),
    retryable: expectBoolean(raw.retryable, 'response.failure.retryable'),
    message: expectString(raw.message, 'response.failure.message'),
  };
}

/** 严格校验并投影 POST /v1/guard 的响应体。 */
export function parseEvaluation(value: unknown): GuardEvaluation {
  const raw = expectRecord(value, 'response');
  const status = expectEnum(raw.status, EVALUATION_STATUSES, 'response.status');
  const decision = expectEnum(raw.decision, DECISIONS, 'response.decision');
  const evaluation: GuardEvaluation = {
    evaluationId: expectString(raw.evaluationId, 'response.evaluationId'),
    status,
    cursor: expectNullableString(raw.cursor, 'response.cursor'),
    decision,
    allowed: status === 'completed' && decision === 'allow',
    mode: expectEnum(raw.mode, GUARDRAIL_MODES, 'response.mode'),
    callId: expectString(raw.callId, 'response.callId'),
    actionHash: expectString(raw.actionHash, 'response.actionHash'),
    matched: expectBoolean(raw.matched, 'response.matched'),
    wouldBlock: expectBoolean(raw.wouldBlock, 'response.wouldBlock'),
    wouldAsk: expectBoolean(raw.wouldAsk, 'response.wouldAsk'),
    decisionSource: expectEnum(raw.decisionSource, DECISION_SOURCES, 'response.decisionSource'),
    assessment: raw.assessment === null ? null : parseAssessment(raw.assessment),
    rule: raw.rule === null ? null : parseRule(raw.rule),
    reason: expectNullableString(raw.reason, 'response.reason'),
    failure: raw.failure === null ? null : parseFailure(raw.failure),
    durationMs: expectFiniteNumber(raw.durationMs, 'response.durationMs'),
  };
  const notEvaluatedReason = optionalEnum(
    raw.notEvaluatedReason,
    NOT_EVALUATED_REASONS,
    'response.notEvaluatedReason',
  );
  if (notEvaluatedReason !== undefined) evaluation.notEvaluatedReason = notEvaluatedReason;
  return evaluation;
}
