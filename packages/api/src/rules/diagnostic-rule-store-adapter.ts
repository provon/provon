import type { RuleStore } from '@provon/rules';
import {
  normalizeDiagnosticRuleConfiguration,
  type DiagnosticRule,
} from '@provon/diagnostics/rules/definitions';
import type {
  DiagnosticRuleStore,
  UpdateDiagnosticRuleConfigurationInput,
} from '@provon/diagnostics/rules/store';
import {
  canonicalToDiagnosticRule,
  diagnosticRuleToCanonical,
  DIAGNOSIS_OWNER,
} from '@provon/diagnostics/rules/projection';
import { provisionProjectRules } from './builtin-rules.js';

/**
 * Adapts the unified {@link RuleStore} to the diagnostics-owned
 * {@link DiagnosticRuleStore} port. The diagnosis scheduling, review and
 * backfill pipeline keeps speaking its native port; storage and configuration
 * now live in the single rules table and are projected losslessly.
 */
export class RuleBackedDiagnosticRuleStore implements DiagnosticRuleStore {
  constructor(private readonly rules: RuleStore) {}

  async ensureProject(projectId: string): Promise<void> {
    await provisionProjectRules(this.rules, projectId);
  }

  async listRules(projectId: string): Promise<DiagnosticRule[]> {
    const stored = await this.rules.listRules(projectId, { owner: DIAGNOSIS_OWNER });
    return stored.map((entry) => canonicalToDiagnosticRule(entry.rule));
  }

  async listEnabledRules(projectId: string): Promise<DiagnosticRule[]> {
    const rules = await this.listRules(projectId);
    return rules.filter((rule) => rule.status === 'enabled');
  }

  async getRule(projectId: string, ruleId: string): Promise<DiagnosticRule | null> {
    const entry = await this.rules.getRule(projectId, ruleId);
    if (!entry || entry.owner !== DIAGNOSIS_OWNER) return null;
    return canonicalToDiagnosticRule(entry.rule);
  }

  async updateRuleConfiguration(
    projectId: string,
    ruleId: string,
    input: UpdateDiagnosticRuleConfigurationInput,
  ): Promise<DiagnosticRule | null> {
    await this.ensureProject(projectId);
    const current = await this.rules.getRule(projectId, ruleId);
    if (!current || current.owner !== DIAGNOSIS_OWNER) return null;

    const configuration = normalizeDiagnosticRuleConfiguration(input.configuration);
    const nextRule = diagnosticRuleToCanonical({
      id: current.rule.id,
      key: current.rule.key as DiagnosticRule['key'],
      status: current.rule.enabled ? 'enabled' : 'disabled',
      configuration,
    });
    const updated = await this.rules.updateRule(projectId, ruleId, nextRule);
    return updated ? canonicalToDiagnosticRule(updated.rule) : null;
  }

  async setRuleStatus(
    projectId: string,
    ruleId: string,
    status: DiagnosticRule['status'],
  ): Promise<DiagnosticRule | null> {
    await this.ensureProject(projectId);
    const current = await this.rules.getRule(projectId, ruleId);
    if (!current || current.owner !== DIAGNOSIS_OWNER) return null;

    const nextRule = { ...current.rule, enabled: status === 'enabled' };
    const updated = await this.rules.updateRule(projectId, ruleId, nextRule);
    return updated ? canonicalToDiagnosticRule(updated.rule) : null;
  }
}
