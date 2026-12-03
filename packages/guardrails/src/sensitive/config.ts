import { SENSITIVE_CATEGORIES, type SensitiveContentKind } from './detectors.js';
import { sensitiveGuardrailDescriptors } from '../catalog.js';
import type { GuardrailRule } from '../types.js';
import { redactionModeIsReversible } from './redaction-mode.js';

/**
 * Unmasking defaults on: the upstream model and every stored trace still see
 * redaction tokens, while the client response restores caller-submitted values.
 * An explicit `unmask: false` keeps tokens visible to the client as well.
 */
export function sensitiveUnmaskEnabled(params: Record<string, unknown> | undefined): boolean {
  return params?.unmask !== false;
}

/**
 * Rejects non-boolean `unmask` values at settings write time rather than
 * coercing them, so a typo cannot silently change the client-facing privacy
 * behaviour.
 */
export function assertSensitiveUnmask(params: Record<string, unknown> | undefined): void {
  const unmask = params?.unmask;
  if (unmask !== undefined && typeof unmask !== 'boolean') {
    throw new Error(`guardrail unmask must be a boolean, got ${JSON.stringify(unmask)}`);
  }
}

/**
 * Rejects configs whose `categories` entry names no detector, so a typo fails at
 * settings write time (400) instead of silently disabling the guardrail.
 */
export function assertSensitiveCategories(
  kind: SensitiveContentKind,
  params: Record<string, unknown> | undefined,
): void {
  const raw = params?.categories;
  if (raw === undefined) return;
  if (!Array.isArray(raw)) {
    throw new Error(`${kind} guardrail categories must be an array of strings`);
  }
  const known: ReadonlySet<string> = new Set(SENSITIVE_CATEGORIES[kind]);
  for (const entry of raw) {
    if (typeof entry !== 'string' || !known.has(entry.trim())) {
      throw new Error(`unknown ${kind} guardrail category: ${JSON.stringify(entry)}`);
    }
  }
}

/**
 * Validates the optional output scanning mode: chunk-wise low-latency scanning
 * or full segment buffering. Unknown values fail at settings write time (400)
 * instead of being silently ignored.
 */
export function assertSensitiveStreamMode(params: Record<string, unknown> | undefined): void {
  const mode = params?.streamMode;
  if (mode === undefined) return;
  if (mode !== 'chunk' && mode !== 'segment') {
    throw new Error(
      `guardrail streamMode must be 'chunk' or 'segment', got ${JSON.stringify(mode)}`,
    );
  }
}

const SENSITIVE_GUARDRAIL_IDS = new Set(
  sensitiveGuardrailDescriptors().map((descriptor) => descriptor.id),
);

/**
 * Client unmasking is possible only when every data-protection rule both keeps
 * the default `unmask: true` and uses the reversible `placeholder` mode.
 * Masking and keyed-hash pseudonymization are irreversible by design, and one
 * irreversible rule disables restoration for the whole exchange, because the
 * delivery stream cannot restore some rules and leave others replaced.
 */
export function clientUnmaskEnabled(plugins: readonly GuardrailRule[]): boolean {
  return plugins
    .filter((plugin) => plugin.enabled !== false && SENSITIVE_GUARDRAIL_IDS.has(plugin.id))
    .every((plugin) => plugin.config?.unmask !== false && redactionModeIsReversible(plugin.config));
}
