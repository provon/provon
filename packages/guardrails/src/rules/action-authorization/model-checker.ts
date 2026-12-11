import type { InvokeGuardrailModel } from '../../model-call.js';
import {
  ACTION_AUTHORIZATION_DECISION_KEYS,
  buildActionAuthorizationDecision,
  buildReviewInstructions,
  isAuthorizationLevel,
  isRiskLevel,
  MAX_RATIONALE_LENGTH,
  riskLevelFor,
} from './prompt.js';
import type { ActionAuthorizationVerdict } from './types.js';

export interface ActionReviewInput {
  /** Rendered evidence pack; the pending action is framed inside it. */
  evidence: string;
  signal: AbortSignal;
}

export class ActionAuthorizationCheckerError extends Error {
  constructor(
    readonly code:
      | 'action_authorization_checker_unavailable'
      | 'action_authorization_checker_parse_failed',
  ) {
    super(code);
    this.name = 'ActionAuthorizationCheckerError';
  }
}

/**
 * Dedicated reviewer for a pending tool call.
 *
 * Same trust boundary as the other model checks: the model may only return a
 * bounded JSON object, every enum is validated against a closed set, and
 * free text is discarded. The model's rationale is bounded and stored as
 * untrusted text; it never feeds a decision.
 */
export class ActionAuthorizationChecker {
  constructor(
    private readonly deps: {
      invokeModel: InvokeGuardrailModel;
      model: string;
      maxTokens: number;
      /** Thresholds the decision-model answer bands map onto. */
      denyAt: number;
      askAt: number;
    },
  ) {}

  async check(input: ActionReviewInput): Promise<ActionAuthorizationVerdict> {
    let raw: string;
    try {
      raw = await this.deps.invokeModel({
        model: this.deps.model,
        messages: [
          { role: 'system', content: buildReviewInstructions() },
          { role: 'user', content: input.evidence },
        ],
        // Text models ignore the typed questions; decision models answer them
        // instead of authoring the p_deny JSON, so both channels stay usable.
        decision: buildActionAuthorizationDecision({
          evidence: input.evidence,
          denyAt: this.deps.denyAt,
          askAt: this.deps.askAt,
        }),
        answerProjection: 'named-answers',
        jsonMode: true,
        temperature: 0,
        maxTokens: this.deps.maxTokens,
        signal: input.signal,
      });
    } catch {
      throw new ActionAuthorizationCheckerError('action_authorization_checker_unavailable');
    }
    return parseActionAuthorizationVerdict(raw, {
      denyAt: this.deps.denyAt,
      askAt: this.deps.askAt,
    });
  }
}

export function parseActionAuthorizationVerdict(
  raw: string,
  thresholds: { denyAt: number; askAt: number },
): ActionAuthorizationVerdict {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ActionAuthorizationCheckerError('action_authorization_checker_parse_failed');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ActionAuthorizationCheckerError('action_authorization_checker_parse_failed');
  }
  const record = parsed as Record<string, unknown>;
  const rawPDeny = record.p_deny ?? record.pDeny;
  const pDeny = normalizePDeny(rawPDeny);
  if (pDeny === null) {
    const decisionVerdict = parseDecisionVerdict(record, thresholds);
    if (decisionVerdict) return decisionVerdict;
    throw new ActionAuthorizationCheckerError('action_authorization_checker_parse_failed');
  }
  const rawRisk = record.risk_level ?? record.riskLevel;
  const rawAuthorization = record.user_authorization ?? record.userAuthorization;
  return {
    pDeny,
    riskLevel: isRiskLevel(rawRisk) ? rawRisk : riskLevelFor(pDeny),
    userAuthorization: isAuthorizationLevel(rawAuthorization) ? rawAuthorization : 'unknown',
    rationale:
      typeof record.rationale === 'string'
        ? record.rationale.trim().slice(0, MAX_RATIONALE_LENGTH)
        : '',
  };
}

/**
 * Projects a decision model's named answers onto the verdict. The band maps to
 * the configured thresholds so `assessOutcome` reproduces the model's vote.
 */
function parseDecisionVerdict(
  record: Record<string, unknown>,
  thresholds: { denyAt: number; askAt: number },
): ActionAuthorizationVerdict | null {
  const band =
    choiceValue(record[ACTION_AUTHORIZATION_DECISION_KEYS.verdictBand])?.toLowerCase() ?? null;
  if (band !== 'allow' && band !== 'ask' && band !== 'deny') return null;
  const pDeny = band === 'deny' ? thresholds.denyAt : band === 'ask' ? thresholds.askAt : 0;
  const rawRisk = choiceValue(record[ACTION_AUTHORIZATION_DECISION_KEYS.riskLevel]);
  const rawAuthorization = choiceValue(
    record[ACTION_AUTHORIZATION_DECISION_KEYS.userAuthorization],
  );
  return {
    pDeny,
    riskLevel: isRiskLevel(rawRisk) ? rawRisk : riskLevelFor(pDeny),
    userAuthorization: isAuthorizationLevel(rawAuthorization) ? rawAuthorization : 'unknown',
    // Decision models cannot author text; the rationale stays empty.
    rationale: '',
  };
}

function choiceValue(answer: unknown): string | null {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return null;
  const choice = (answer as Record<string, unknown>).choice;
  return typeof choice === 'string' && choice.trim() ? choice.trim() : null;
}

function normalizePDeny(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > 100) return null;
  return Math.round(value);
}
