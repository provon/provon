import type { Rule, RuleFamilySettings } from './rule.js';

/**
 * Field patch for a rule statement. Every field is optional; the API boundary
 * validates the patch and the service serializes writes. The merge here is
 * deliberately shallow at the statement level: a supplied `evaluators` /
 * `actions` / `match` replaces that whole collection, while unknown top-level
 * fields and the `extensions` bag survive.
 */
export type RulePatch = Partial<Rule>;

function mergeExtensions(
  current: Readonly<Record<string, unknown>> | undefined,
  patch: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (!current && !patch) return undefined;
  return { ...current, ...patch };
}

/**
 * Applies a field patch to a rule without mutating the input. Unknown
 * top-level keys present on the base are retained at runtime (forward
 * compatibility), and the `extensions` bags are merged key-by-key so a patch
 * cannot erase unrelated extension entries.
 */
export function applyRulePatch(rule: Rule, patch: RulePatch): Rule {
  const merged: Rule = { ...rule, ...patch };
  const extensions = mergeExtensions(rule.extensions, patch.extensions);
  if (extensions !== undefined) merged.extensions = extensions;
  return merged;
}

/** Returns a copy of the rule with only its enabled flag changed. */
export function withRuleEnabled(rule: Rule, enabled: boolean): Rule {
  return { ...rule, enabled };
}

/** Field patch for a family-settings document. */
export type FamilySettingsPatch = Partial<RuleFamilySettings>;

/**
 * Merges a family-settings patch without mutating the input. The `extensions`
 * and `scheduling` bags merge key-by-key; scalar neutral fields replace.
 * Unknown keys on the base are retained by the spread.
 */
export function applyFamilySettingsPatch(
  current: RuleFamilySettings,
  patch: FamilySettingsPatch,
): RuleFamilySettings {
  const merged: RuleFamilySettings = { ...current, ...patch };
  const extensions = mergeExtensions(current.extensions, patch.extensions);
  if (extensions !== undefined) merged.extensions = extensions;
  if (current.scheduling || patch.scheduling) {
    merged.scheduling = { ...current.scheduling, ...patch.scheduling };
  }
  return merged;
}
