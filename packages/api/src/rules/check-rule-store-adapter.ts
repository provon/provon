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
  CHECKS_OWNER,
} from '@provon/checks/rules/projection';
import { provisionProjectRules } from './builtin-rules.js';

export function projectBuiltinCheckRule(entry: StoredRule | null): CheckRule | null {
  const key = entry?.rule.key;
  return entry?.owner === CHECKS_OWNER && key && isCheckRuleKey(key)
    ? canonicalToCheckRule(entry.rule)
    : null;
}

/**
 * Adapts the unified {@link RuleStore} to the checks-owned
 * {@link CheckRuleStore} port. The check scheduling, review and
 * backfill pipeline keeps speaking its native port; storage and configuration
 * now live in the single rules table and are projected losslessly.
 */
export class RuleBackedCheckRuleStore implements CheckRuleStore {
  constructor(private readonly rules: RuleStore) {}

  async ensureProject(projectId: string): Promise<void> {
    await provisionProjectRules(this.rules, projectId);
  }

  async listRules(projectId: string): Promise<CheckRule[]> {
    const stored = await this.rules.listRules(projectId, { owner: CHECKS_OWNER });
    return stored.map(projectBuiltinCheckRule).filter((rule) => rule !== null);
  }

  async listEnabledRules(projectId: string): Promise<CheckRule[]> {
    const rules = await this.listRules(projectId);
    return rules.filter((rule) => rule.status === 'enabled');
  }

  async getRule(projectId: string, ruleId: string): Promise<CheckRule | null> {
    return projectBuiltinCheckRule(await this.rules.getRule(projectId, ruleId));
  }

  async updateRuleConfiguration(
    projectId: string,
    ruleId: string,
    input: UpdateCheckRuleConfigurationInput,
  ): Promise<CheckRule | null> {
    await this.ensureProject(projectId);
    const current = await this.getRule(projectId, ruleId);
    if (!current) return null;

    const configuration = normalizeCheckRuleConfiguration(input.configuration);
    const nextRule = checkRuleToCanonical({
      id: current.id,
      key: current.key,
      status: current.status,
      configuration,
    });
    const updated = await this.rules.updateRule(projectId, ruleId, nextRule);
    return projectBuiltinCheckRule(updated);
  }

  async setRuleStatus(
    projectId: string,
    ruleId: string,
    status: CheckRule['status'],
  ): Promise<CheckRule | null> {
    await this.ensureProject(projectId);
    const current = await this.rules.getRule(projectId, ruleId);
    if (!current || !projectBuiltinCheckRule(current)) return null;

    const nextRule = { ...current.rule, enabled: status === 'enabled' };
    const updated = await this.rules.updateRule(projectId, ruleId, nextRule);
    return projectBuiltinCheckRule(updated);
  }
}
