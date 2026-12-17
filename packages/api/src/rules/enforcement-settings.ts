import type { RuleStore } from '@provon/rules';
import {
  canonicalRulesToGuardrailPlugins,
  ENFORCEMENT_OWNER,
  familySettingsToGuardrailConfig,
} from '@provon/guardrails/rule-projection';
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';

export interface EnforcementSettings {
  config: GuardrailConfig;
  plugins: GuardrailRule[];
}

/**
 * Reads the synchronous enforcement family from the unified rule store and
 * projects it to the exact native `GuardrailConfig` + plugin list the existing
 * checks/input/output/tool-check engines consume.
 */
export async function loadEnforcementSettings(
  ruleStore: RuleStore,
  projectId: string,
): Promise<EnforcementSettings> {
  const [storedRules, familySettings] = await Promise.all([
    ruleStore.listRules(projectId, { owner: ENFORCEMENT_OWNER }),
    ruleStore.getFamilySettings(projectId, ENFORCEMENT_OWNER),
  ]);
  const config = familySettings
    ? familySettingsToGuardrailConfig(familySettings)
    : familySettingsToGuardrailConfig({});
  const plugins = canonicalRulesToGuardrailPlugins(storedRules.map((entry) => entry.rule));
  return { config, plugins };
}
