import type { RuleStore, StoredRule } from '@provon/rules';
import {
  isCheckRuleKey,
  normalizeCheckRuleConfiguration,
  type CheckRule,
} from '@provon/checks/rules/definitions';
import type { CheckRuleStore, UpdateCheckRuleConfigurationInput } from '@provon/checks/rules/store';
import {
  canonicalToCheckRule,
  checkRuleToCanonical,
  GUIDE_OWNER,
} from '@provon/checks/rules/projection';
import { provisionProjectRules } from './builtin-rules.js';

export function projectBuiltinGuideRule(entry: StoredRule | null): CheckRule | null {
  const key = entry?.rule.key;
  return entry?.owner === GUIDE_OWNER && key && isCheckRuleKey(key)
    ? canonicalToCheckRule(entry.rule)
    : null;
}

/**
 * Adapts the unified {@link RuleStore} to the checks-owned
 * {@link CheckRuleStore} port that backs the Guide family. Guide rules live in
 * the single rules table and are projected losslessly.
 */
export class RuleBackedGuideRuleStore implements CheckRuleStore {
  constructor(private readonly rules: RuleStore) {}

  async ensureProject(projectId: string): Promise<void> {
    await provisionProjectRules(this.rules, projectId);
  }

  async listRules(projectId: string): Promise<CheckRule[]> {
    const stored = await this.rules.listRules(projectId, { owner: GUIDE_OWNER });
    return stored.map(projectBuiltinGuideRule).filter((rule) => rule !== null);
  }

  async listEnabledRules(projectId: string): Promise<CheckRule[]> {
    const rules = await this.listRules(projectId);
    return rules.filter((rule) => rule.status === 'enabled');
  }

  async getRule(projectId: string, ruleId: string): Promise<CheckRule | null> {
    return projectBuiltinGuideRule(await this.rules.getRule(projectId, ruleId));
  }

  async updateRuleConfiguration(
    projectId: string,
    ruleId: string,
    input: UpdateCheckRuleConfigurationInput,
  ): Promise<CheckRule | null> {
    await this.ensureProject(projectId);
    const current = await this.getRule(projectId, ruleId);
    if (!current) return null;

    const configuration = normalizeCheckRuleConfiguration(current.key, input.configuration);
    const nextRule = checkRuleToCanonical({
      id: current.id,
      key: current.key,
      status: current.status,
      configuration,
    });
    const updated = await this.rules.updateRule(projectId, ruleId, nextRule);
    return projectBuiltinGuideRule(updated);
  }

  async setRuleStatus(
    projectId: string,
    ruleId: string,
    status: CheckRule['status'],
  ): Promise<CheckRule | null> {
    await this.ensureProject(projectId);
    const current = await this.rules.getRule(projectId, ruleId);
    if (!current || !projectBuiltinGuideRule(current)) return null;

    const nextRule = { ...current.rule, enabled: status === 'enabled' };
    const updated = await this.rules.updateRule(projectId, ruleId, nextRule);
    return projectBuiltinGuideRule(updated);
  }
}
