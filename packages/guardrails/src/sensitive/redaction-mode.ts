import type { GuardrailRule } from '../types.js';
import { guardrailDescriptor } from '../catalog.js';
/**
 * How a detected sensitive value is replaced before it reaches the upstream
 * model. The vocabulary follows the industry-standard redaction operator
 * taxonomy (Azure PII redaction policies; Microsoft Presidio operators):
 *
 * - `placeholder` (default): an exchange-local typed placeholder such as
 *   `<EMAIL_ADDRESS_1>`. The upstream and stored traces see the placeholder;
 *   the client response can restore caller-submitted values (`unmask`).
 * - `masking`: an irreversible, human-readable partial mask such as
 *   `a***@example.com` or `************4242`. No key, no restoration.
 * - `pseudonymization`: an irreversible, deployment-wide deterministic keyed
 *   hash (`h<keyId>.<base64url>`, HMAC-SHA-256). Same value maps to the same
 *   surrogate across requests, keeping shared prompt prefixes cache-affine.
 */
export type RedactionMode = 'placeholder' | 'masking' | 'pseudonymization';

const VALID_REDACTION_MODES = new Set<RedactionMode>([
  'placeholder',
  'masking',
  'pseudonymization',
]);

export const DEFAULT_REDACTION_MODE: RedactionMode = 'placeholder';

export function redactionModeOf(params: Record<string, unknown> | undefined): RedactionMode {
  const mode = params?.redactionMode;
  return typeof mode === 'string' && VALID_REDACTION_MODES.has(mode as RedactionMode)
    ? (mode as RedactionMode)
    : DEFAULT_REDACTION_MODE;
}

/** Masking and keyed hashing cannot be reversed on the client response. */
export function redactionModeIsReversible(params: Record<string, unknown> | undefined): boolean {
  return redactionModeOf(params) === 'placeholder';
}

export function redactionModeUsesKey(params: Record<string, unknown> | undefined): boolean {
  return redactionModeOf(params) === 'pseudonymization';
}

/**
 * Validates the optional redaction mode at settings write time so a typo fails
 * loudly (400) instead of silently falling back to the default.
 */
export function assertRedactionMode(params: Record<string, unknown> | undefined): void {
  const mode = params?.redactionMode;
  if (mode === undefined) return;
  if (!VALID_REDACTION_MODES.has(String(mode) as RedactionMode)) {
    throw new Error(
      `guardrail redactionMode must be one of ${[...VALID_REDACTION_MODES].join(', ')}, got ${JSON.stringify(mode)}`,
    );
  }
}

export function requiresPseudonymizationKey(rules: readonly GuardrailRule[]): boolean {
  return rules.some(
    (rule) =>
      rule.enabled &&
      guardrailDescriptor(rule.id)?.kind === 'sensitive' &&
      redactionModeUsesKey(rule.config),
  );
}
