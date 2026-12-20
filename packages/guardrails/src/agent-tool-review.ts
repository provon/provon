import { actionHash } from './agent-tool-evidence.js';
import { isRecord } from './json.js';
import type { PendingToolAction } from './types.js';

/**
 * Shared reading of the synchronous `POST /v1/guard` response for the two
 * agent hosts — the CLI hook runtime and the in-process dsh plugin. Both must
 * interpret the same wire verdict identically (strict decision vocabulary,
 * posture, cursor, rule/assessment facts and the action-hash echo). Transport,
 * deadlines, failure modes and host-specific output contracts stay in the host
 * runtimes; this module is pure and performs no fetch or process access.
 */

export const GUARD_REVIEW_DECISIONS = ['allow', 'deny', 'ask'] as const;

export type GuardReviewDecision = (typeof GUARD_REVIEW_DECISIONS)[number];

/**
 * Strict parser for the verdict vocabulary. An unrecognized value — including a
 * missing field — returns `null` so callers route it through their failure
 * policy instead of silently treating it as `allow`.
 */
export function parseGuardReviewDecision(value: unknown): GuardReviewDecision | null {
  return value === 'allow' || value === 'deny' || value === 'ask' ? value : null;
}

/**
 * Project posture on the guard wire. The project-wide audit/enforce switch was
 * removed; audit vs enforcement is carried per rule action, so the response
 * posture is only `off` or `enforce`. Any other value degrades to `off`.
 */
export type GuardReviewMode = 'off' | 'enforce';

export function parseGuardReviewMode(value: unknown): GuardReviewMode {
  return value === 'enforce' ? 'enforce' : 'off';
}

export interface GuardReviewRule {
  pluginId: string;
  action: string;
  category?: string;
}

export interface GuardReviewAssessment {
  outcome: GuardReviewDecision;
  riskLevel: string;
  userAuthorization: string;
  pDeny: number;
}

/** Normalized client view of one guard evaluation response. */
export interface GuardReview {
  decision: GuardReviewDecision;
  /** Raw server status token (`completed`/`failed`/`timed_out`/…); hosts own classification. */
  status: string;
  mode: GuardReviewMode;
  /** Opaque server watermark echoed on the next delta; `null` when absent. */
  cursor: string | null;
  matched: boolean;
  wouldBlock: boolean;
  wouldAsk: boolean;
  reason: string | null;
  rule: GuardReviewRule | null;
  assessment: GuardReviewAssessment | null;
}

/**
 * Verify the action hash the server echoed for the reviewed action. A mismatch
 * means the verdict belongs to a different action; callers must deny rather
 * than execute. Non-string echoes never match.
 */
export async function guardReviewActionHashMatches(
  echoedHash: unknown,
  action: PendingToolAction,
): Promise<boolean> {
  return echoedHash === (await actionHash(action));
}

/**
 * Parse and normalize a guard response body. Returns `null` when the body is
 * not an object or its `decision` is not a recognized verdict — the safety
 * gate every host applies before honoring the response. Optional facts use the
 * same defensive defaults on every host.
 */
export function parseGuardReview(body: unknown): GuardReview | null {
  const record = isRecord(body) ? body : null;
  if (!record) return null;
  const decision = parseGuardReviewDecision(record.decision);
  if (!decision) return null;

  const ruleRecord = isRecord(record.rule) ? record.rule : null;
  const category = nonEmptyString(ruleRecord?.category);
  const assessmentRecord = isRecord(record.assessment) ? record.assessment : null;

  return {
    decision,
    status: nonEmptyString(record.status) ?? 'completed',
    mode: parseGuardReviewMode(record.mode),
    cursor: nonEmptyString(record.cursor),
    matched: record.matched === true,
    wouldBlock: record.wouldBlock === true,
    wouldAsk: record.wouldAsk === true,
    reason: nonEmptyString(record.reason),
    rule: ruleRecord
      ? {
          pluginId: nonEmptyString(ruleRecord.pluginId) ?? 'unknown',
          action: nonEmptyString(ruleRecord.action) ?? 'unknown',
          ...(category ? { category } : {}),
        }
      : null,
    assessment: assessmentRecord
      ? {
          outcome: parseGuardReviewDecision(assessmentRecord.outcome) ?? 'allow',
          riskLevel: nonEmptyString(assessmentRecord.riskLevel) ?? 'unknown',
          userAuthorization: nonEmptyString(assessmentRecord.userAuthorization) ?? 'unknown',
          pDeny:
            typeof assessmentRecord.pDeny === 'number' && Number.isFinite(assessmentRecord.pDeny)
              ? assessmentRecord.pDeny
              : 0,
        }
      : null,
  };
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
