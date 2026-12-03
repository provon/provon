import type {
  DiagnosticRule,
  DiagnosticRuleConfiguration,
  DiagnosticRuleStatus,
} from './definitions.js';

export interface UpdateDiagnosticRuleConfigurationInput {
  configuration: DiagnosticRuleConfiguration;
}

export interface DiagnosticRuleStore {
  ensureProject(projectId: string): Promise<void>;
  listRules(projectId: string): Promise<DiagnosticRule[]>;
  listEnabledRules(projectId: string): Promise<DiagnosticRule[]>;
  getRule(projectId: string, ruleId: string): Promise<DiagnosticRule | null>;
  updateRuleConfiguration(
    projectId: string,
    ruleId: string,
    input: UpdateDiagnosticRuleConfigurationInput,
  ): Promise<DiagnosticRule | null>;
  setRuleStatus(
    projectId: string,
    ruleId: string,
    status: DiagnosticRuleStatus,
  ): Promise<DiagnosticRule | null>;
}
