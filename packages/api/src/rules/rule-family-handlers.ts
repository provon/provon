import type { Rule, RuleStore, StoredRule } from '@provon/rules';
import { validateRule } from '@provon/rules';
import { assertGuardrailPluginAction } from '@provon/guardrails/catalog';
import { assertGuardrailConfig } from '@provon/guardrails/validation';
import {
  canonicalToGuardrailRule,
  GUARDRAILS_OWNER,
  guardrailRuleToCanonical,
} from '@provon/guardrails/rule-projection';
import type { GuardrailRule } from '@provon/guardrails/types';
import {
  normalizeDiagnosticRuleConfiguration,
  type DiagnosticRule,
} from '@provon/diagnostics/rules/definitions';
import {
  canonicalToDiagnosticRule,
  diagnosticRuleToCanonical,
  DIAGNOSIS_OWNER,
} from '@provon/diagnostics/rules/projection';
import {
  canonicalToMemoryRule,
  memoryRuleToCanonical,
  MEMORY_OWNER,
} from '@provon/memory/projection';
import { normalizeMemoryRuleConfiguration } from '@provon/memory';
import { RULE_CAPABILITIES } from './capabilities.js';
import type {
  ParsedGuardrailRulePatch,
  ParsedDiagnosisRulePatch,
  ParsedMemoryRulePatch,
} from './inputs.js';

/** Reject a canonical rule the capability registry cannot execute. */
export function assertCanonicalRule(rule: Rule): void {
  const result = validateRule(rule, RULE_CAPABILITIES);
  if (!result.valid) {
    throw new Error(`Invalid rule configuration: ${result.errors.join('; ')}`);
  }
}

/**
 * One registered rule family's use-case behaviour: projecting a stored
 * envelope into its native product rule and applying a validated patch.
 *
 * The HTTP adapter validates wire input through `inputs.ts`; these handlers own
 * the merge/normalization/canonicalization and persistence boundary. Adding a
 * rule family means registering one handler here plus a parser and a
 * `RuleCapability`; the routes and service dispatch never grow another branch.
 */
export interface RuleFamilyHandler {
  owner: string;
  project(entry: StoredRule): unknown;
  applyPatch(
    store: RuleStore,
    projectId: string,
    ruleId: string,
    patch: unknown,
  ): Promise<{ revision: number; rule: unknown } | null>;
}

export async function applyGuardrailPatch(
  store: RuleStore,
  projectId: string,
  ruleId: string,
  patch: ParsedGuardrailRulePatch,
): Promise<{ revision: number; rule: GuardrailRule } | null> {
  const current = await store.getRule(projectId, ruleId);
  if (!current || current.owner !== GUARDRAILS_OWNER) return null;

  const native = canonicalToGuardrailRule(current.rule);
  const next: GuardrailRule = {
    id: native.id,
    enabled: patch.enabled ?? native.enabled,
    ...(patch.priority === null
      ? {}
      : patch.priority !== undefined
        ? { priority: patch.priority }
        : native.priority !== undefined
          ? { priority: native.priority }
          : {}),
    ...(patch.config !== undefined
      ? { config: patch.config }
      : native.config !== undefined
        ? { config: native.config }
        : {}),
  };

  if (next.config) assertGuardrailPluginAction(next.id, next.config);
  // An enabled rule must compile at runtime: apply the same full parameter
  // validation as the profile PUT so a typo (unknown category, empty word
  // list) is rejected with 400 instead of persisting a silent no-op. Disabled
  // rules may keep unvalidated drafts because the registry never prepares
  // them until they are enabled.
  if (next.enabled !== false) assertGuardrailConfig(next.id, next.config);
  const canonical = guardrailRuleToCanonical(next);
  assertCanonicalRule(canonical);

  const updated = await store.updateRule(projectId, ruleId, canonical, {
    ...(patch.expectedRevision !== undefined ? { expectedRevision: patch.expectedRevision } : {}),
  });
  return updated
    ? { revision: updated.revision, rule: canonicalToGuardrailRule(updated.rule) }
    : null;
}

export async function applyDiagnosisPatch(
  store: RuleStore,
  projectId: string,
  ruleId: string,
  patch: ParsedDiagnosisRulePatch,
): Promise<{ revision: number; rule: DiagnosticRule } | null> {
  const current = await store.getRule(projectId, ruleId);
  if (!current || current.owner !== DIAGNOSIS_OWNER) return null;

  const existing = canonicalToDiagnosticRule(current.rule);
  const configuration = patch.configuration
    ? normalizeDiagnosticRuleConfiguration({
        ...existing.configuration,
        ...patch.configuration,
      } as DiagnosticRule['configuration'])
    : existing.configuration;
  const status = patch.status ?? existing.status;

  const canonical = diagnosticRuleToCanonical({
    id: current.rule.id,
    key: existing.key,
    status,
    configuration,
  });
  assertCanonicalRule(canonical);

  const updated = await store.updateRule(projectId, ruleId, canonical, {
    ...(patch.expectedRevision !== undefined ? { expectedRevision: patch.expectedRevision } : {}),
  });
  return updated
    ? { revision: updated.revision, rule: canonicalToDiagnosticRule(updated.rule) }
    : null;
}

export async function applyMemoryPatch(
  store: RuleStore,
  projectId: string,
  ruleId: string,
  patch: ParsedMemoryRulePatch,
) {
  const current = await store.getRule(projectId, ruleId);
  if (!current || current.owner !== MEMORY_OWNER) return null;

  const existing = canonicalToMemoryRule(current.rule);
  const configuration = patch.configuration
    ? normalizeMemoryRuleConfiguration(
        { ...existing.configuration, ...patch.configuration },
        existing.configuration.kinds,
      )
    : existing.configuration;
  const status = patch.status ?? existing.status;

  const canonical = memoryRuleToCanonical({
    id: current.rule.id,
    key: existing.key,
    status,
    configuration,
  });
  assertCanonicalRule(canonical);

  const updated = await store.updateRule(projectId, ruleId, canonical, {
    ...(patch.expectedRevision !== undefined ? { expectedRevision: patch.expectedRevision } : {}),
  });
  return updated ? { revision: updated.revision, rule: canonicalToMemoryRule(updated.rule) } : null;
}

function handler<TPatch>(
  owner: string,
  project: (entry: StoredRule) => unknown,
  apply: (
    store: RuleStore,
    projectId: string,
    ruleId: string,
    patch: TPatch,
  ) => Promise<{ revision: number; rule: unknown } | null>,
): RuleFamilyHandler {
  return {
    owner,
    project,
    applyPatch: (store, projectId, ruleId, patch) =>
      apply(store, projectId, ruleId, patch as TPatch),
  };
}

export const RULE_FAMILY_HANDLERS: readonly RuleFamilyHandler[] = [
  handler(GUARDRAILS_OWNER, (entry) => canonicalToGuardrailRule(entry.rule), applyGuardrailPatch),
  handler(DIAGNOSIS_OWNER, (entry) => canonicalToDiagnosticRule(entry.rule), applyDiagnosisPatch),
  handler(MEMORY_OWNER, (entry) => canonicalToMemoryRule(entry.rule), applyMemoryPatch),
];

const HANDLER_BY_OWNER = new Map(RULE_FAMILY_HANDLERS.map((entry) => [entry.owner, entry]));

export function ruleFamilyHandler(owner: string): RuleFamilyHandler | undefined {
  return HANDLER_BY_OWNER.get(owner);
}
