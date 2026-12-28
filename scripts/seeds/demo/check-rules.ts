import {
  BUILTIN_CHECK_RULES,
  defaultCheckRuleConfiguration,
  hashBuiltinCheckRuleId,
  normalizeCheckRuleConfiguration,
} from '@provon/checks/rules/definitions';
import {
  checkRuleToCanonical,
  CHECKS_BINDING_ID,
  CHECKS_OWNER,
} from '@provon/checks/rules/projection';
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';

/**
 * Seed the built-in check rules into the unified rule store, then apply
 * an operator customization that catches repetitive loops earlier.
 */
export async function seedCheckRules(db: MetaDb, projectId: string): Promise<number> {
  const store = new DrizzleRuleStore(db);
  const now = Date.now();

  const builtins = BUILTIN_CHECK_RULES.map((definition) => {
    const id = hashBuiltinCheckRuleId(projectId, definition.key);
    const rule = checkRuleToCanonical({
      id,
      key: definition.key,
      status: 'enabled',
      configuration: definition.defaultConfiguration,
    });
    return {
      owner: CHECKS_OWNER,
      bindingId: CHECKS_BINDING_ID,
      rule,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
  });
  await store.ensureRules(projectId, builtins);

  // Catch repetition / no-progress loops earlier: lower the signal floor and
  // raise the severity the loop category surfaces at.
  const toolCorrectnessId = hashBuiltinCheckRuleId(projectId, 'tool-correctness');
  const toolRule = await store.getRule(projectId, toolCorrectnessId);
  if (toolRule) {
    const configuration = normalizeCheckRuleConfiguration({
      ...defaultCheckRuleConfiguration(),
      minSignalScore: 0.18,
      signalOverrides: {
        'repetition-no-progress': { severity: 'high' },
      },
    });
    await store.updateRule(
      projectId,
      toolCorrectnessId,
      checkRuleToCanonical({
        id: toolCorrectnessId,
        key: 'tool-correctness',
        status: 'enabled',
        configuration,
      }),
    );
  }

  return BUILTIN_CHECK_RULES.length;
}
