import type { RuleStore } from '@provon/rules';
import {
  canonicalRulesToGuardrailPlugins,
  GUARDRAILS_OWNER,
  familySettingsToGuardrailConfig,
} from '@provon/guardrails/rule-projection';
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';

export interface GuardrailsSettings {
  config: GuardrailConfig;
  plugins: GuardrailRule[];
}

/**
 * Reads the guardrails family from the unified rule store and projects it to
 * the exact native `GuardrailConfig` + plugin list the synchronous
 * enforcement engines (checks/input/output/tool-check) consume.
 */
export async function loadGuardrailsSettings(
  ruleStore: RuleStore,
  projectId: string,
): Promise<GuardrailsSettings> {
  const [storedRules, familySettings] = await Promise.all([
    ruleStore.listRules(projectId, { owner: GUARDRAILS_OWNER }),
    ruleStore.getFamilySettings(projectId, GUARDRAILS_OWNER),
  ]);
  const config = familySettings
    ? familySettingsToGuardrailConfig(familySettings)
    : familySettingsToGuardrailConfig({});
  const plugins = canonicalRulesToGuardrailPlugins(storedRules.map((entry) => entry.rule));
  return { config, plugins };
}
