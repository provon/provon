import type { RedactionTokens } from './sensitive/redaction-tokens.js';
import type { SensitiveValueReplacer } from './sensitive/pseudonym.js';
import type { GuardrailAction, GuardrailDirection } from './types.js';

/**
 * The single input shape every deterministic guardrail matcher receives.
 * Replaces the per-matcher positional argument lists so cross-cutting context
 * (the exchange redaction vault, the resolved action) can be added without
 * touching every matcher signature.
 */
export interface GuardrailScanInput {
  pluginId: string;
  config: Record<string, unknown> | undefined;
  direction: GuardrailDirection;
  /** The configured action this rule takes when it matches. */
  action: GuardrailAction;
  bodyText: string;
  /** Pre-parsed request body when the caller already has one; matchers parse on demand otherwise. */
  body?: Record<string, unknown> | null;
  /** Exchange-local redaction ledger shared with the delivery stage. */
  vault?: RedactionTokens;
  /**
   * Deployment-wide keyed-hash replacer, present only when a rule selects
   * `redactionMode: 'pseudonymization'`.
   */
  valueReplacer?: SensitiveValueReplacer;
  /**
   * The request's system instruction, resolved by the API output plugin from
   * the parsed request body. Only the system-prompt-leakage rule consumes it;
   * matchers that do not need it ignore the field.
   */
  systemPrompt?: string;
}
