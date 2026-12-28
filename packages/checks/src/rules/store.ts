import type { CheckRule, CheckRuleConfiguration, CheckRuleStatus } from './definitions.js';

export interface UpdateCheckRuleConfigurationInput {
  configuration: CheckRuleConfiguration;
}

export interface CheckRuleStore {
  ensureProject(projectId: string): Promise<void>;
  listRules(projectId: string): Promise<CheckRule[]>;
  listEnabledRules(projectId: string): Promise<CheckRule[]>;
  getRule(projectId: string, ruleId: string): Promise<CheckRule | null>;
  updateRuleConfiguration(
    projectId: string,
    ruleId: string,
    input: UpdateCheckRuleConfigurationInput,
  ): Promise<CheckRule | null>;
  setRuleStatus(
    projectId: string,
    ruleId: string,
    status: CheckRuleStatus,
  ): Promise<CheckRule | null>;
}
