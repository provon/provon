import type { RuleFamily } from './rule-roster';

/**
 * The effective operating state of one rule as rendered on its card.
 *
 * The family badge answers "which family does this rule belong to"; a status
 * answers "what does this rule actually do right now". The global project
 * posture was removed, so the card itself is the single source of truth for
 * guardrail behaviour: an enabled guardrail rule acts according to its
 * own action, and a disabled rule (or any diagnosis family switched off) is
 * idle.
 */
export type RuleStatusKey = 'off' | 'log' | 'block' | 'transform' | 'diagnosing' | 'learning';

/** Semantic colour token family; never raw palette values. */
export type RuleStatusTone = 'muted' | 'info' | 'destructive' | 'warning' | 'primary';

export interface RuleStatus {
  key: RuleStatusKey;
  /** Short pill label, e.g. Log / Block / Redact / Diagnosing. */
  label: string;
  tone: RuleStatusTone;
  /** Longer explanation used as the pill tooltip. */
  hint: string;
}

export interface DeriveRuleStatusInput {
  family: RuleFamily;
  enabled: boolean;
  /** Guardrail rule action; ignored for diagnosis and when disabled. */
  action?: string;
  /**
   * Label for a `transform` action. Data-protection rules redact content;
   * other groups limit/rewrite requests or output.
   */
  transformLabel?: string;
}

const OFF_STATUS: RuleStatus = {
  key: 'off',
  label: 'Off',
  tone: 'muted',
  hint: 'This rule is switched off and is not evaluated.',
};

/**
 * Derive the canonical card status from the rule family, on/off state and the
 * enforcement action. Pure so the visual language is unit-testable.
 */
export function deriveRuleStatus(input: DeriveRuleStatusInput): RuleStatus {
  if (!input.enabled) return OFF_STATUS;

  if (input.family === 'diagnosis') {
    return {
      key: 'diagnosing',
      label: 'Diagnosing',
      tone: 'primary',
      hint: 'Runs after conversations settle and records findings without blocking traffic.',
    };
  }

  if (input.family === 'memory') {
    return {
      key: 'learning',
      label: 'Learning',
      tone: 'primary',
      hint: 'Extracts durable memories from settled conversations and injects them as context.',
    };
  }

  switch (input.action) {
    case 'block':
      return {
        key: 'block',
        label: 'Block',
        tone: 'destructive',
        hint: 'Matching traffic is rejected before it reaches the model or tool.',
      };
    case 'transform':
      return {
        key: 'transform',
        label: input.transformLabel ?? 'Transform',
        tone: 'warning',
        hint: 'Matching content is rewritten before it reaches the model or client.',
      };
    case 'audit':
    default:
      return {
        key: 'log',
        label: 'Log',
        tone: 'info',
        hint: 'Matches are recorded without changing or blocking traffic.',
      };
  }
}
