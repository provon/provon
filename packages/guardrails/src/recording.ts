import type { GuardrailRecordDestination } from './types.js';

export const GUARDRAIL_RECORD_DESTINATIONS = ['trace', 'finding'] as const;

/**
 * Per-rule recording destination for guardrails. Guardrail hits stay in Traces
 * by default; operators opt a rule into also publishing a Finding.
 */
export const DEFAULT_GUARDRAIL_RECORD_DESTINATION: GuardrailRecordDestination = 'trace';

export function isGuardrailRecordDestination(value: unknown): value is GuardrailRecordDestination {
  return (
    typeof value === 'string' &&
    (GUARDRAIL_RECORD_DESTINATIONS as readonly string[]).includes(value)
  );
}

/** Normalizes an untrusted per-rule recording value; invalid values fall back to trace. */
export function normalizeGuardrailRecordDestination(value: unknown): GuardrailRecordDestination {
  return isGuardrailRecordDestination(value) ? value : DEFAULT_GUARDRAIL_RECORD_DESTINATION;
}

/** True when the rule publishes Findings in addition to retaining its trace. */
export function recordDestinationPublishesFinding(
  destination: GuardrailRecordDestination | undefined,
): boolean {
  return destination === 'finding';
}
