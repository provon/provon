import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';
import { scanGuardrailHits, type GuardrailHit } from './provider-policy-block.js';

/**
 * Cue-only detector (detection-layer downgrade for the three lexical branches of the
 * legacy `provider-policy-block.ts` detector).
 *
 * Guardrail wording that CANNOT be structurally closed is still an objective,
 * cheap-to-compute marker worth handing to the model:
 *
 *  - `mentioned` — the wording sits inside a *successful* tool result. A captcha
 *    interstitial served with HTTP 200 is textually indistinguishable from a
 *    fetched article about jailbreaks; structure cannot separate them.
 *  - `narrative` — the wording appears in chat messages / retrieval narration.
 *  - `internal_runtime` — a stderr traceback quotes guardrail wording but crashed
 *    an internal orchestrator model-generation span (or post-dates an empty
 *    subagent turn), so the rejection likely did not block a user-facing step.
 *
 * None of these closes a finding, so the detector emits only neutral
 * {@link import('../cue.js').EvidenceCue}s and never an observation, a
 * category verdict, or a score. The review bridge routes the cues under the
 * `safety-policy-block` lens for the model to adjudicate.
 */
export const guardrailWordingCueDetector: DiagnosticDetector = {
  key: 'guardrail-wording',
  findingType: 'safety-policy-block',
  reviewLens: 'safety-policy-block',

  evaluate(ctx: DetectorContext): Observation[] {
    for (const hit of scanGuardrailHits(ctx)) {
      // Structurally closed user-facing blockers belong to the closed detector; a
      // recovered hit is already recorded as a recovered observation.
      if (hit.evidence === 'blocked' && hit.runtimeGrade === 'blocked') continue;
      // A recovered wording mention is not even worth a marker: the problem it
      // quoted was demonstrably worked around.
      if (hit.recovered) continue;
      ctx.cue({
        marker: 'negative_wording',
        event: hit.node,
        quote: cueQuote(hit),
        payload: {
          guardrailType: hit.type,
          evidenceTier: hit.evidence,
          internalRuntime: hit.runtimeGrade === 'internal_review',
        },
      });
    }
    return [];
  },
};

function cueQuote(hit: GuardrailHit): string | null {
  const text = (hit.node.content ?? hit.node.title ?? '').trim();
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}
