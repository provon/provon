import type { RuleStore } from '@provon/rules';
import {
  canonicalRulesToGuardrailPlugins,
  ENFORCE_OWNER,
  familySettingsToGuardrailConfig,
} from '@provon/guardrails/rule-projection';
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';

export interface EnforceSettings {
  config: GuardrailConfig;
  plugins: GuardrailRule[];
}

/**
 * Reads the Enforce family from the unified rule store and projects it to the
 * exact native `GuardrailConfig` + plugin list the synchronous enforcement
 * engines (checks/input/output/tool-check) consume.
 */
export async function loadEnforceSettings(
  ruleStore: RuleStore,
  projectId: string,
): Promise<EnforceSettings> {
  const [storedRules, familySettings] = await Promise.all([
    ruleStore.listRules(projectId, { owner: ENFORCE_OWNER }),
    ruleStore.getFamilySettings(projectId, ENFORCE_OWNER),
  ]);
  const config = familySettings
    ? familySettingsToGuardrailConfig(familySettings)
    : familySettingsToGuardrailConfig({});
  const plugins = canonicalRulesToGuardrailPlugins(storedRules.map((entry) => entry.rule));
  return { config, plugins };
}
