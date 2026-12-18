import type { RuleFamilySettings, RuleStore, StoredRule } from '@provon/rules';
import { GUARDRAIL_CATALOG } from '@provon/guardrails/catalog';
import {
  ENFORCEMENT_BINDING_ID,
  ENFORCEMENT_OWNER,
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
import { enforcementSeedFor } from './default-enforcement.js';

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
 * Most enforcement plugins are seeded disabled with their catalog default
 * action: model-backed or noisy controls stay opt-in. A curated high-precision
 * subset (secret leakage and a catastrophic-command floor) is enabled at block
 * action so an installed guard intercepts irreversible high-impact calls out
 * of the box. Diagnosis families seed enabled at their balanced defaults,
 * matching the existing `diagnostic_rules` seeding.
 */
export function buildBuiltinRuleSet(projectId: string, now: number): BuiltinRuleSet {
  const enforcementRules: StoredRule[] = GUARDRAIL_CATALOG.map((descriptor) => {
    const seed = enforcementSeedFor(descriptor.id);
    return envelope(
      ENFORCEMENT_OWNER,
      ENFORCEMENT_BINDING_ID,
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

  return {
    rules: [...enforcementRules, ...diagnosisRules],
    familySettings: {
      // Project-wide guardrail mode was removed; enforcement is owned by each
      // rule's enabled flag and action. The family record stays as an empty
      // settings slot for future family-level fields.
      [ENFORCEMENT_OWNER]: {},
      [DIAGNOSIS_OWNER]: {},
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
