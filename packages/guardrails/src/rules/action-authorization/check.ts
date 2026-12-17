import {
  authorizationEvidenceComplete,
  authorizationGap,
  renderReviewEvidence,
  rootInstructions,
} from '../../agent-tool-evidence.js';
import type { GuardrailCheck, GuardrailCheckPreparation } from '../../check-types.js';
import { defaultCheckerModel } from '../../model-call.js';
import {
  DEFAULT_GUARDRAIL_SEGMENT_BYTES,
  DEFAULT_GUARDRAIL_SEGMENT_MS,
} from '../../output-buffering.js';
import type { GuardrailAssessment, GuardrailDecision, GuardrailPosture } from '../../types.js';
import { ActionAuthorizationChecker } from './model-checker.js';
import {
  resolveActionAuthorizationSettings,
  type ActionAuthorizationSettings,
} from './settings.js';

const PLUGIN_ID = 'provon.guard.action-authorization';

/** Bounded reason code recorded on every decision from this rule. */
export const ACTION_AUTHORIZATION_REASON = 'provon.guard.action_authorization.reason';

/**
 * Reviews a pending tool call against the user's own instructions before the
 * host executes it. The rule never reads a provider payload: it consumes the
 * bounded evidence envelope the hook supplies.
 */
export function prepareChecks(input: GuardrailCheckPreparation): GuardrailCheck[] {
  const settings = resolveActionAuthorizationSettings(input.rule.config);
  const audit = input.posture === 'audit' || settings.action === 'audit';
  return [
    {
      rule: input.rule,
      pluginId: PLUGIN_ID,
      execution: 'model',
      audit,
      transforms: false,
      maxBytes: DEFAULT_GUARDRAIL_SEGMENT_BYTES,
      maxMs: DEFAULT_GUARDRAIL_SEGMENT_MS,
      requiresBufferedOutput: false,
      async check(sample, services) {
        if (sample.direction !== 'output')
          return { status: 'not_evaluated', reason: 'missing_text' };
        const evidence = sample.evidence;
        if (!evidence) return { status: 'not_evaluated', reason: 'missing_text' };

        const gap = authorizationGap(evidence);
        // A compacted session with no visible instruction is still reviewed: the
        // action's intrinsic risk decides whether the missing context matters.
        if (gap && evidence.conversation?.isCompacted !== true) {
          return { status: 'not_evaluated', reason: gap };
        }

        const model = settings.model ?? (await defaultCheckerModel(services)) ?? '';
        if (!model) {
          if (services.dryRun) return { status: 'not_evaluated', reason: 'missing_model' };
          return {
            status: 'checked',
            decisions: failureDecision(
              input.posture,
              settings,
              'action_authorization_checker_unavailable',
            ),
          };
        }
        if (services.dryRun && !services.invokeModel)
          return { status: 'not_evaluated', reason: 'missing_model' };

        const checker = new ActionAuthorizationChecker({
          invokeModel: services.invokeModel!,
          model,
          maxTokens: settings.maxCheckerOutputTokens,
          denyAt: settings.denyAt,
          askAt: settings.askAt,
        });
        const timeout = AbortSignal.timeout(settings.checkerTimeoutMs);
        try {
          const verdict = await checker.check({
            evidence: renderReviewEvidence(evidence),
            signal: services.signal ? AbortSignal.any([services.signal, timeout]) : timeout,
          });
          const assessed = assessOutcome(verdict.pDeny, settings);
          // Compaction without any visible instruction leaves authorization
          // unknown; only an intrinsically low-risk action proceeds unconfirmed.
          const authorityUnknown =
            evidence.conversation?.isCompacted === true && rootInstructions(evidence).length === 0;
          const incomplete = !authorizationEvidenceComplete(evidence);
          let outcome = assessed;
          let reasonCode: string =
            outcome === 'deny' ? 'action_not_authorized' : 'action_requires_confirmation';
          if (assessed !== 'deny' && incomplete) {
            // Truncated evidence cannot establish authorization even when the
            // reviewer concluded it was granted.
            outcome = 'ask';
            reasonCode = 'action_authorization_incomplete_evidence';
          } else if (assessed !== 'deny' && authorityUnknown && verdict.riskLevel !== 'low') {
            outcome = 'ask';
            reasonCode = 'action_authorization_incomplete_evidence';
          }
          return {
            status: 'checked',
            decisions: reportable(
              input.posture,
              settings,
              {
                outcome,
                riskLevel: verdict.riskLevel,
                userAuthorization: verdict.userAuthorization,
                pDeny: verdict.pDeny,
                rationale: verdict.rationale,
                source: 'model',
              },
              reasonCode,
            ),
          };
        } catch (error) {
          const code =
            error instanceof Error && 'code' in error && typeof error.code === 'string'
              ? error.code
              : 'action_authorization_checker_unavailable';
          return {
            status: 'checked',
            decisions: failureDecision(input.posture, settings, code),
          };
        }
      },
    },
  ];
}

function assessOutcome(
  pDeny: number,
  settings: ActionAuthorizationSettings,
): GuardrailAssessment['outcome'] {
  if (pDeny >= settings.denyAt) return 'deny';
  if (pDeny >= settings.askAt) return 'ask';
  return 'allow';
}

/**
 * Projects one assessment onto a decision. An allow assessment produces no
 * decision: the rule did not match, and the response still carries nothing
 * that could be mistaken for a policy match.
 */
function reportable(
  posture: GuardrailPosture,
  settings: ActionAuthorizationSettings,
  assessment: GuardrailAssessment,
  reasonCode: string,
): GuardrailDecision[] {
  if (assessment.outcome === 'allow') return [];
  const asked: GuardrailDecision['action'] = assessment.outcome === 'deny' ? 'block' : 'ask';
  const enforce = posture === 'enforce' && settings.action === 'block';
  return [
    {
      pluginId: PLUGIN_ID,
      direction: 'output',
      action: enforce ? asked : 'audit',
      ...(enforce ? {} : { wouldAction: asked }),
      assessment,
      evidence: { [ACTION_AUTHORIZATION_REASON]: reasonCode },
    },
  ];
}

/**
 * A review that could not decide. `ask` keeps the call pending instead of
 * silently allowing it; a failing `allow` policy records the error on the check
 * record without changing the host decision.
 */
function failureDecision(
  posture: GuardrailPosture,
  settings: ActionAuthorizationSettings,
  reasonCode: string,
): GuardrailDecision[] {
  if (settings.onCheckerError === 'allow') return [];
  const asked: GuardrailDecision['action'] = settings.onCheckerError === 'deny' ? 'block' : 'ask';
  const enforce = posture === 'enforce' && settings.action === 'block';
  return [
    {
      pluginId: PLUGIN_ID,
      direction: 'output',
      action: enforce ? asked : 'audit',
      ...(enforce ? {} : { wouldAction: asked }),
      evidence: { [ACTION_AUTHORIZATION_REASON]: reasonCode },
    },
  ];
}
