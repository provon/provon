import type { RuleFamilySettings, RuleStore, StoredRule } from '@provon/rules';
import { GUARDRAIL_CATALOG } from '@provon/guardrails/catalog';
import {
  ENFORCE_BINDING_ID,
  ENFORCE_OWNER,
  guardrailRuleToCanonical,
} from '@provon/guardrails/rule-projection';
import { BUILTIN_CHECK_RULES, hashBuiltinCheckRuleId } from '@provon/checks/rules/definitions';
import {
  GUIDE_BINDING_ID,
  GUIDE_OWNER,
  checkRuleToCanonical,
} from '@provon/checks/rules/projection';
import { MEMORY_RULE_DEFINITION, MEMORY_RULE_KEY, hashMemoryRuleId } from '@provon/memory';
import { LEARN_BINDING_ID, LEARN_OWNER, memoryRuleToCanonical } from '@provon/memory/projection';
import { enforceSeedFor } from './default-enforce.js';

export interface BuiltinRuleSet {
  rules: StoredRule[];
  familySettings: Record<string, RuleFamilySettings>;
}

function envelope(
  owner: string,
  bindingId: string,
  rule: StoredRule['rule'],
  now: number,
): StoredRule {
  return { owner, bindingId, rule, revision: 1, createdAt: now, updatedAt: now };
}

/**
 * Builds the canonical built-in rule set for one project.
 *
 * Enforce (guardrails) plugins are seeded disabled with their catalog default
 * action: model-backed or noisy controls stay opt-in. A curated high-precision
 * subset (secret leakage and a catastrophic-command floor) is enabled at block
 * action so an installed guard intercepts irreversible high-impact calls out
 * of the box. Guide (check) families seed enabled at their balanced defaults.
 * Learn (memory) ships disabled because extraction incurs model calls.
 */
export function buildBuiltinRuleSet(projectId: string, now: number): BuiltinRuleSet {
  const enforceRules: StoredRule[] = GUARDRAIL_CATALOG.map((descriptor) => {
    const seed = enforceSeedFor(descriptor.id);
    return envelope(
      ENFORCE_OWNER,
      ENFORCE_BINDING_ID,
      guardrailRuleToCanonical({
        id: descriptor.id,
        enabled: seed.enabled,
        config: seed.config ?? { action: descriptor.defaultAction },
      }),
      now,
    );
  });

  const guideRules: StoredRule[] = BUILTIN_CHECK_RULES.map((definition) =>
    envelope(
      GUIDE_OWNER,
      GUIDE_BINDING_ID,
      checkRuleToCanonical({
        id: hashBuiltinCheckRuleId(projectId, definition.key),
        key: definition.key,
        status: 'enabled',
        configuration: definition.defaultConfiguration,
      }),
      now,
    ),
  );

  // Memory extraction incurs model calls (screening + extraction), so the
  // single policy ships disabled; a project opts in and configures focus points.
  const learnRules: StoredRule[] = [
    envelope(
      LEARN_OWNER,
      LEARN_BINDING_ID,
      memoryRuleToCanonical({
        id: hashMemoryRuleId(projectId, MEMORY_RULE_KEY),
        key: MEMORY_RULE_KEY,
        status: 'disabled',
        configuration: MEMORY_RULE_DEFINITION.defaultConfiguration,
      }),
      now,
    ),
  ];

  return {
    rules: [...enforceRules, ...guideRules, ...learnRules],
    familySettings: {
      // Enforce posture is owned by each rule's enabled flag and action. The
      // family records stay as empty settings slots for future family fields.
      [ENFORCE_OWNER]: {},
      [GUIDE_OWNER]: {},
      [LEARN_OWNER]: {},
    },
  };
}

/**
 * Idempotently provisions a project's unified rule set. Existing rows are kept
 * (ensureRules/ensureFamilySettings use ON CONFLICT DO NOTHING), so repeated
 * first-touch calls never overwrite user edits or duplicate rows.
 */
export async function provisionProjectRules(
  store: RuleStore,
  projectId: string,
  now: number = Date.now(),
): Promise<BuiltinRuleSet> {
  const builtin = buildBuiltinRuleSet(projectId, now);
  await store.ensureRules(projectId, builtin.rules);
  await store.ensureFamilySettings(projectId, builtin.familySettings);
  return builtin;
}
