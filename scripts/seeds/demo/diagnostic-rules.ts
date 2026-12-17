import {
  BUILTIN_DIAGNOSTIC_RULES,
  defaultDiagnosticRuleConfiguration,
  hashBuiltinDiagnosticRuleId,
  normalizeDiagnosticRuleConfiguration,
} from '@provon/diagnostics/rules/definitions';
import {
  diagnosticRuleToCanonical,
  DIAGNOSIS_BINDING_ID,
  DIAGNOSIS_OWNER,
} from '@provon/diagnostics/rules/projection';
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';

/**
 * Seed the built-in diagnosis rules into the unified rule store, then apply
 * the operator customizations a real project ships with: one rule tuned more
 * aggressively for repetitive loops, one rule paused while the team tunes its
 * precision.
 */
export async function seedDiagnosticRules(db: MetaDb, projectId: string): Promise<number> {
  const store = new DrizzleRuleStore(db);
  const now = Date.now();

  const builtins = BUILTIN_DIAGNOSTIC_RULES.map((definition) => {
    const id = hashBuiltinDiagnosticRuleId(projectId, definition.key);
    const rule = diagnosticRuleToCanonical({
      id,
      key: definition.key,
      status: 'enabled',
      configuration: definition.defaultConfiguration,
    });
    return {
      owner: DIAGNOSIS_OWNER,
      bindingId: DIAGNOSIS_BINDING_ID,
      rule,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
  });
  await store.ensureRules(projectId, builtins);

  // Catch repetition / no-progress loops earlier: lower the signal floor and
  // raise the severity the loop category surfaces at.
  const toolCorrectnessId = hashBuiltinDiagnosticRuleId(projectId, 'tool-correctness');
  const toolRule = await store.getRule(projectId, toolCorrectnessId);
  if (toolRule) {
    const configuration = normalizeDiagnosticRuleConfiguration({
      ...defaultDiagnosticRuleConfiguration(),
      minSignalScore: 0.18,
      signalOverrides: {
        'repetition-no-progress': { severity: 'high' },
      },
    });
    await store.updateRule(
      projectId,
      toolCorrectnessId,
      diagnosticRuleToCanonical({
        id: toolCorrectnessId,
        key: 'tool-correctness',
        status: 'enabled',
        configuration,
      }),
    );
  }

  // The unsupported-claim detector is paused while precision is tuned.
  const groundingId = hashBuiltinDiagnosticRuleId(projectId, 'answer-grounding');
  const groundingRule = await store.getRule(projectId, groundingId);
  if (groundingRule) {
    await store.updateRule(projectId, groundingId, { ...groundingRule.rule, enabled: false });
  }

  return BUILTIN_DIAGNOSTIC_RULES.length;
}
