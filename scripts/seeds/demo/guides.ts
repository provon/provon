import {
  BUILTIN_GUIDES,
  defaultGuideConfiguration,
  hashBuiltinGuideId,
  normalizeGuideConfiguration,
} from '@provon/guides/definitions';
import { guideToCanonical, GUIDE_BINDING_ID, GUIDE_OWNER } from '@provon/guides/projection';
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';

/**
 * Seed the built-in guides into the unified rule store, then apply an
 * operator customization that demonstrates a terminology preference.
 */
export async function seedGuides(db: MetaDb, organizationId: string): Promise<number> {
  const store = new DrizzleRuleStore(db);
  const now = Date.now();

  const builtins = BUILTIN_GUIDES.map((definition) => {
    const id = hashBuiltinGuideId(organizationId, definition.key);
    const rule = guideToCanonical({
      id,
      key: definition.key,
      status: 'enabled',
      configuration: definition.defaultConfiguration,
    });
    return {
      owner: GUIDE_OWNER,
      bindingId: GUIDE_BINDING_ID,
      rule,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
  });
  await store.ensureRules(organizationId, builtins);

  const terminologyId = hashBuiltinGuideId(organizationId, 'docs-terminology');
  const terminologyRule = await store.getRule(organizationId, terminologyId);
  if (terminologyRule) {
    const configuration = normalizeGuideConfiguration('docs-terminology', {
      ...defaultGuideConfiguration('docs-terminology'),
      terms: [{ prefer: 'Provon', avoid: ['provon app'] }],
    });
    await store.updateRule(
      organizationId,
      terminologyId,
      guideToCanonical({
        id: terminologyId,
        key: 'docs-terminology',
        status: 'enabled',
        configuration,
      }),
    );
  }

  return BUILTIN_GUIDES.length;
}
