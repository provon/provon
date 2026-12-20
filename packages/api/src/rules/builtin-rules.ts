import type { RuleFamilySettings, RuleStore, StoredRule } from '@provon/rules';
import { GUARDRAIL_CATALOG } from '@provon/guardrails/catalog';
import {
  GUARDRAILS_BINDING_ID,
  GUARDRAILS_OWNER,
  guardrailRuleToCanonical,
} from '@provon/guardrails/rule-projection';
import {
  BUILTIN_DIAGNOSTIC_RULES,
  hashBuiltinDiagnosticRuleId,
} from '@provon/diagnostics/rules/definitions';
import {
  DIAGNOSIS_BINDING_ID,
  DIAGNOSIS_OWNER,
  diagnosticRuleToCanonical,
} from '@provon/diagnostics/rules/projection';
import { MEMORY_RULE_DEFINITION, MEMORY_RULE_KEY, hashMemoryRuleId } from '@provon/memory';
import { MEMORY_BINDING_ID, MEMORY_OWNER, memoryRuleToCanonical } from '@provon/memory/projection';
import { guardrailSeedFor } from './default-guardrails.js';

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
 * Most guardrail plugins are seeded disabled with their catalog default
 * action: model-backed or noisy controls stay opt-in. A curated high-precision
 * subset (secret leakage and a catastrophic-command floor) is enabled at block
 * action so an installed guard intercepts irreversible high-impact calls out
 * of the box. Diagnosis families seed enabled at their balanced defaults,
 * matching the existing `diagnostic_rules` seeding.
 */
export function buildBuiltinRuleSet(projectId: string, now: number): BuiltinRuleSet {
  const guardrailRules: StoredRule[] = GUARDRAIL_CATALOG.map((descriptor) => {
    const seed = guardrailSeedFor(descriptor.id);
    return envelope(
      GUARDRAILS_OWNER,
      GUARDRAILS_BINDING_ID,
      guardrailRuleToCanonical({
        id: descriptor.id,
        enabled: seed.enabled,
        config: seed.config ?? { action: descriptor.defaultAction },
      }),
      now,
    );
  });

  const diagnosisRules: StoredRule[] = BUILTIN_DIAGNOSTIC_RULES.map((definition) =>
    envelope(
      DIAGNOSIS_OWNER,
      DIAGNOSIS_BINDING_ID,
      diagnosticRuleToCanonical({
        id: hashBuiltinDiagnosticRuleId(projectId, definition.key),
        key: definition.key,
        status: 'enabled',
        configuration: definition.defaultConfiguration,
      }),
      now,
    ),
  );

  // Memory extraction incurs model calls (screening + extraction), so the
  // single policy ships disabled; a project opts in and configures focus points.
  const memoryRules: StoredRule[] = [
    envelope(
      MEMORY_OWNER,
      MEMORY_BINDING_ID,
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
    rules: [...guardrailRules, ...diagnosisRules, ...memoryRules],
    familySettings: {
      // Project-wide guardrail mode was removed; the posture is owned by each
      // rule's enabled flag and action. The family record stays as an empty
      // settings slot for future family-level fields.
      [GUARDRAILS_OWNER]: {},
      [DIAGNOSIS_OWNER]: {},
      [MEMORY_OWNER]: {},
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
