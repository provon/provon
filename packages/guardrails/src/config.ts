import { isRecord } from './json.js';
import { normalizeGuardrailEvidenceCapture } from './evidence-capture.js';
import type { GuardrailConfig, GuardrailFailureDecision, GuardrailMode } from './types.js';

export function normalizeGuardrailConfig(value: unknown): GuardrailConfig {
  const record = isRecord(value) ? value : {};
  const mode: GuardrailMode =
    record.mode === 'off' || record.mode === 'audit' || record.mode === 'enforce'
      ? record.mode
      : 'enforce';
  const parallelChecks =
    typeof record.parallelChecks === 'boolean' ? record.parallelChecks : undefined;
  const onEvaluationFailure = failureDecision(record.onEvaluationFailure);
  return {
    mode,
    ...(parallelChecks === undefined ? {} : { parallelChecks }),
    ...(onEvaluationFailure === undefined ? {} : { onEvaluationFailure }),
    ...(record.evidenceCapture === undefined
      ? {}
      : { evidenceCapture: normalizeGuardrailEvidenceCapture(record.evidenceCapture) }),
  };
}

/**
 * Only an explicit choice is stored; the boundary applies its own `ask` default
 * so untouched project settings keep their original shape.
 */
function failureDecision(value: unknown): GuardrailFailureDecision | undefined {
  return value === 'allow' || value === 'deny' || value === 'ask' ? value : undefined;
}
