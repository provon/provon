import {
  BUILTIN_DIAGNOSTIC_RULES,
  hashBuiltinDiagnosticRuleId,
  defaultDiagnosticRuleConfiguration,
} from '@provon/diagnostics/rules/definitions';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { DrizzleDiagnosticRuleStore } from '@provon/meta-store/findings/diagnostic-rule-store';

/**
 * Seed the built-in diagnostic rules, then apply the operator customizations a
 * real project ships with rather than leaving every rule at defaults: one rule
 * tuned more aggressively for repetitive loops, one rule paused while the team
 * tunes its precision.
 */
export async function seedDiagnosticRules(db: MetaDb, projectId: string): Promise<number> {
  const store = new DrizzleDiagnosticRuleStore(db);
  await store.ensureProject(projectId);

  // Catch repetition / no-progress loops earlier: lower the signal floor and
  // raise the severity the loop category surfaces at, so long-horizon loops
  // land in the high-severity queue instead of waiting for the default threshold.
  await store.updateRuleConfiguration(
    projectId,
    hashBuiltinDiagnosticRuleId(projectId, 'tool-correctness'),
    {
      configuration: {
        ...defaultDiagnosticRuleConfiguration(),
        minSignalScore: 0.18,
        signalOverrides: {
          'repetition-no-progress': { severity: 'high' },
        },
      },
    },
  );

  // The unsupported-claim detector is paused while the team tunes its precision
  // against the support eval set; the rule stays seeded but out of the pipeline.
  await store.setRuleStatus(
    projectId,
    hashBuiltinDiagnosticRuleId(projectId, 'answer-grounding'),
    'disabled',
  );

  return BUILTIN_DIAGNOSTIC_RULES.length;
}
