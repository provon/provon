import type { FindingsDb } from '../db/scopes.js';
import { and, asc, eq } from 'drizzle-orm';
import {
  BUILTIN_DIAGNOSTIC_RULES,
  hashBuiltinDiagnosticRuleId,
  diagnosticRuleDefinition,
  isDiagnosticRuleKey,
  normalizeDiagnosticRuleConfiguration,
  type DiagnosticRule,
  type DiagnosticRuleStatus,
} from '@provon/diagnostics/rules/definitions';
import type {
  DiagnosticRuleStore,
  UpdateDiagnosticRuleConfigurationInput,
} from '@provon/diagnostics/rules/store';

import { diagnosticRules } from '../schema/index.js';

type RuleRow = typeof diagnosticRules.$inferSelect;

export class DrizzleDiagnosticRuleStore implements DiagnosticRuleStore {
  constructor(private readonly db: FindingsDb) {}

  /**
   * Seed built-in rules once per project. The common path is a single indexed
   * existence read; only unseen projects pay for the insert. Concurrent
   * first-touch seeds converge on the same rows via ON CONFLICT DO NOTHING.
   */
  async ensureProject(projectId: string): Promise<void> {
    const existing = await this.db
      .select({ id: diagnosticRules.id })
      .from(diagnosticRules)
      .where(eq(diagnosticRules.projectId, projectId))
      .limit(1)
      .get();
    if (existing) return;
    const now = Date.now();
    await this.db
      .insert(diagnosticRules)
      .values(
        BUILTIN_DIAGNOSTIC_RULES.map((definition) => ({
          projectId: projectId,
          id: hashBuiltinDiagnosticRuleId(projectId, definition.key),
          ruleKey: definition.key,
          status: 'enabled' as const,
          configurationJson: definition.defaultConfiguration,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .onConflictDoNothing();
  }

  async listRules(projectId: string): Promise<DiagnosticRule[]> {
    const rows = await this.db
      .select()
      .from(diagnosticRules)
      .where(eq(diagnosticRules.projectId, projectId))
      .orderBy(asc(diagnosticRules.createdAt));
    const order = new Map(
      BUILTIN_DIAGNOSTIC_RULES.map((definition, index) => [definition.key, index]),
    );
    return rows.map(ruleFromRow).sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));
  }

  async listEnabledRules(projectId: string): Promise<DiagnosticRule[]> {
    const rows = await this.listRules(projectId);
    return rows.filter((rule) => rule.status === 'enabled');
  }

  async getRule(projectId: string, ruleId: string): Promise<DiagnosticRule | null> {
    const row = await this.db
      .select()
      .from(diagnosticRules)
      .where(and(eq(diagnosticRules.projectId, projectId), eq(diagnosticRules.id, ruleId)))
      .limit(1)
      .get();
    return row ? ruleFromRow(row) : null;
  }

  async updateRuleConfiguration(
    projectId: string,
    ruleId: string,
    input: UpdateDiagnosticRuleConfigurationInput,
  ): Promise<DiagnosticRule | null> {
    await this.ensureProject(projectId);
    const rows = await this.db
      .update(diagnosticRules)
      .set({
        configurationJson: normalizeDiagnosticRuleConfiguration(input.configuration),
        updatedAt: Date.now(),
      })
      .where(and(eq(diagnosticRules.projectId, projectId), eq(diagnosticRules.id, ruleId)))
      .returning({ id: diagnosticRules.id });
    return rows[0] ? this.getRule(projectId, ruleId) : null;
  }

  async setRuleStatus(
    projectId: string,
    ruleId: string,
    status: DiagnosticRuleStatus,
  ): Promise<DiagnosticRule | null> {
    await this.ensureProject(projectId);
    const rows = await this.db
      .update(diagnosticRules)
      .set({ status, updatedAt: Date.now() })
      .where(and(eq(diagnosticRules.projectId, projectId), eq(diagnosticRules.id, ruleId)))
      .returning({ id: diagnosticRules.id });
    return rows[0] ? this.getRule(projectId, ruleId) : null;
  }
}

function ruleFromRow(row: RuleRow): DiagnosticRule {
  if (!isDiagnosticRuleKey(row.ruleKey)) {
    throw new Error(`Unknown diagnostic rule key: ${row.ruleKey}`);
  }
  const definition = diagnosticRuleDefinition(row.ruleKey);
  return {
    id: row.id,
    key: row.ruleKey,
    name: definition.name,
    description: definition.description,
    status: row.status,
    categoryKeys: [...definition.categoryKeys],
    configuration: normalizeDiagnosticRuleConfiguration(row.configurationJson),
  };
}
