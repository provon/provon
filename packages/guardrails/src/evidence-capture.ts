import type { GuardrailEvidenceCaptureConfig } from './types.js';

/**
 * Supporting-evidence policy normalization.
 *
 * Every enabled rule retains its hits in the request trace and publishes a
 * Finding; this module only normalizes the incidental retention toggles that
 * accompany a retained request (failed exchanges and model-review child
 * spans). The generic capture engine (mode, latency/cost/token/status signals)
 * lives in the trace capability; gateway composes both and owns the runtime
 * decision.
 */

/**
 * Safe defaults for projects that have not configured supporting evidence:
 * keep failed exchanges and reviewer spans.
 */
export const DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE: GuardrailEvidenceCaptureConfig = {
  includeFailed: true,
  includeModelReviews: true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function booleanOrDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Normalizes an untrusted supporting-evidence document. Unknown fields (for
 * example the retired action selection) are ignored; the persisted document is
 * rewritten without them by the projection layer.
 */
export function normalizeGuardrailEvidenceCapture(value: unknown): GuardrailEvidenceCaptureConfig {
  const record = isRecord(value) ? value : {};
  return {
    includeFailed: booleanOrDefault(
      record.includeFailed,
      DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE.includeFailed,
    ),
    includeModelReviews: booleanOrDefault(
      record.includeModelReviews,
      DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE.includeModelReviews,
    ),
  };
}
