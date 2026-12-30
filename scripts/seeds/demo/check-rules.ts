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
 * Seed the built-in check rules into the unified rule store, then
 * apply an operator customization that demonstrates a terminology preference.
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

  const terminologyId = hashBuiltinCheckRuleId(projectId, 'docs-terminology');
  const terminologyRule = await store.getRule(projectId, terminologyId);
  if (terminologyRule) {
    const configuration = normalizeCheckRuleConfiguration('docs-terminology', {
      ...defaultCheckRuleConfiguration('docs-terminology'),
      terms: [{ prefer: 'Provon', avoid: ['provon app'] }],
    });
    await store.updateRule(
      projectId,
      terminologyId,
      checkRuleToCanonical({
        id: terminologyId,
        key: 'docs-terminology',
        status: 'enabled',
        configuration,
      }),
    );
  }

  return BUILTIN_CHECK_RULES.length;
}
