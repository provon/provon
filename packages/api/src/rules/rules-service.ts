import type { RuleStore } from '@provon/rules';
import { assertGuardrailPluginAction } from '@provon/guardrails/catalog';
import { assertGuardrailConfig } from '@provon/guardrails/validation';
import { normalizeGuardrailConfig } from '@provon/guardrails/config';
import {
  canonicalToGuardrailRule,
  ENFORCEMENT_OWNER,
  familySettingsToGuardrailConfig,
  guardrailConfigToFamilySettings,
  guardrailRuleToCanonical,
} from '@provon/guardrails/rule-projection';
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import {
  normalizeDiagnosticRuleConfiguration,
  type DiagnosticRule,
  type DiagnosticRuleConfiguration,
} from '@provon/diagnostics/rules/definitions';
import {
  canonicalToDiagnosticRule,
  diagnosticRuleToCanonical,
  DIAGNOSIS_OWNER,
} from '@provon/diagnostics/rules/projection';
import { validateRule, type Rule } from '@provon/rules';
import { buildBuiltinRuleSet, provisionProjectRules } from './builtin-rules.js';
import { RULE_CAPABILITIES } from './capabilities.js';

export interface RulesDocument {
  enforcement: {
    settings: GuardrailConfig;
    rules: GuardrailRule[];
  };
  diagnosis: {
    rules: DiagnosticRule[];
  };
}

export interface EnforcementRulePatch {
  enabled?: boolean;
  priority?: number | null;
  config?: Record<string, unknown>;
  recordDestination?: 'trace' | 'finding';
  expectedRevision?: number;
}

export interface DiagnosisRulePatch {
  status?: 'enabled' | 'disabled';
  configuration?: Record<string, unknown>;
  expectedRevision?: number;
}

export class RulesService {
  constructor(private readonly store: RuleStore) {}

  /** Provisions built-ins on first open and returns both family views. */
  async getDocument(projectId: string): Promise<RulesDocument> {
    await provisionProjectRules(this.store, projectId);
    const [enforcement, diagnosis, family] = await Promise.all([
      this.store.listRules(projectId, { owner: ENFORCEMENT_OWNER }),
      this.store.listRules(projectId, { owner: DIAGNOSIS_OWNER }),
      this.store.getFamilySettings(projectId, ENFORCEMENT_OWNER),
    ]);
    return {
      enforcement: {
        settings: family
          ? familySettingsToGuardrailConfig(family)
          : familySettingsToGuardrailConfig({}),
        rules: enforcement.map((entry) => canonicalToGuardrailRule(entry.rule)),
      },
      diagnosis: {
        rules: diagnosis.map((entry) => canonicalToDiagnosticRule(entry.rule)),
      },
    };
  }

  async getRuleView(projectId: string, ruleId: string) {
    const entry = await this.store.getRule(projectId, ruleId);
    if (!entry) return null;
    if (entry.owner === ENFORCEMENT_OWNER) {
      return {
        owner: entry.owner,
        revision: entry.revision,
        rule: canonicalToGuardrailRule(entry.rule),
      };
    }
    if (entry.owner === DIAGNOSIS_OWNER) {
      return {
        owner: entry.owner,
        revision: entry.revision,
        rule: canonicalToDiagnosticRule(entry.rule),
      };
    }
    return { owner: entry.owner, revision: entry.revision, rule: entry.rule };
  }

  async patchEnforcementRule(
    projectId: string,
    ruleId: string,
    patch: EnforcementRulePatch,
  ): Promise<{ revision: number; rule: GuardrailRule } | null> {
    const current = await this.store.getRule(projectId, ruleId);
    if (!current || current.owner !== ENFORCEMENT_OWNER) return null;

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
      ...(patch.recordDestination !== undefined
        ? { recordDestination: patch.recordDestination }
        : native.recordDestination !== undefined
          ? { recordDestination: native.recordDestination }
          : {}),
    };

    if (next.config) assertGuardrailPluginAction(next.id, next.config);
    // An enabled rule must compile at runtime: apply the same full parameter
    // validation as the profile PUT so a typo (unknown category, empty word
    // list) is rejected with 400 instead of persisting a silent no-op.
    // Disabled rules may keep unvalidated drafts because the registry never
    // prepares them until they are enabled.
    if (next.enabled !== false) assertGuardrailConfig(next.id, next.config);
    const canonical = guardrailRuleToCanonical(next);
    assertCanonicalValid(canonical);

    const updated = await this.store.updateRule(projectId, ruleId, canonical, {
      ...(patch.expectedRevision !== undefined ? { expectedRevision: patch.expectedRevision } : {}),
    });
    return updated
      ? { revision: updated.revision, rule: canonicalToGuardrailRule(updated.rule) }
      : null;
  }

  async patchDiagnosisRule(
    projectId: string,
    ruleId: string,
    patch: DiagnosisRulePatch,
  ): Promise<{ revision: number; rule: DiagnosticRule } | null> {
    const current = await this.store.getRule(projectId, ruleId);
    if (!current || current.owner !== DIAGNOSIS_OWNER) return null;

    const existing = canonicalToDiagnosticRule(current.rule);
    const configuration = patch.configuration
      ? normalizeDiagnosticRuleConfiguration({
          ...existing.configuration,
          ...patch.configuration,
        } as DiagnosticRuleConfiguration)
      : existing.configuration;
    const status = patch.status ?? existing.status;

    const canonical = diagnosticRuleToCanonical({
      id: current.rule.id,
      key: existing.key,
      status,
      configuration,
    });
    assertCanonicalValid(canonical);

    const updated = await this.store.updateRule(projectId, ruleId, canonical, {
      ...(patch.expectedRevision !== undefined ? { expectedRevision: patch.expectedRevision } : {}),
    });
    return updated
      ? { revision: updated.revision, rule: canonicalToDiagnosticRule(updated.rule) }
      : null;
  }

  async putEnforcementSettings(
    projectId: string,
    config: GuardrailConfig,
  ): Promise<GuardrailConfig> {
    const normalized = normalizeGuardrailConfig(config);
    await this.store.putFamilySettings(
      projectId,
      ENFORCEMENT_OWNER,
      guardrailConfigToFamilySettings(normalized),
    );
    return normalized;
  }

  /**
   * Replaces the whole enforcement profile: family settings plus every
   * submitted rule. Built-in rule rows are immutable catalog identities, so
   * rules absent from the submitted profile are disabled rather than deleted
   * (the runtime effect matches dropping the old config_json plugin entry).
   */
  async replaceEnforcementProfile(
    projectId: string,
    profile: { settings: GuardrailConfig; rules: readonly GuardrailRule[] },
  ): Promise<RulesDocument> {
    await provisionProjectRules(this.store, projectId);
    await this.putEnforcementSettings(projectId, profile.settings);

    const incomingById = new Map(profile.rules.map((rule) => [rule.id, rule]));
    const storedRules = await this.store.listRules(projectId, { owner: ENFORCEMENT_OWNER });
    for (const entry of storedRules) {
      const current = canonicalToGuardrailRule(entry.rule);
      const next = incomingById.get(current.id);
      if (next) {
        if (next.config) assertGuardrailPluginAction(next.id, next.config);
        const canonical = guardrailRuleToCanonical(next);
        assertCanonicalValid(canonical);
        await this.store.updateRule(projectId, entry.rule.id, canonical);
      } else if (current.enabled) {
        const disabled = guardrailRuleToCanonical({ ...current, enabled: false });
        assertCanonicalValid(disabled);
        await this.store.updateRule(projectId, entry.rule.id, disabled);
      }
    }
    return this.getDocument(projectId);
  }

  async putDiagnosisSettings(
    projectId: string,
    settings: { scheduling?: Record<string, unknown> },
  ): Promise<{ scheduling?: Record<string, unknown> }> {
    const current = (await this.store.getFamilySettings(projectId, DIAGNOSIS_OWNER)) ?? {};
    const next = {
      ...current,
      ...(settings.scheduling !== undefined ? { scheduling: settings.scheduling } : {}),
    };
    await this.store.putFamilySettings(projectId, DIAGNOSIS_OWNER, next);
    return { scheduling: next.scheduling };
  }

  /** Restores every built-in rule and family setting to its shipped default. */
  async reset(projectId: string): Promise<RulesDocument> {
    const builtin = buildBuiltinRuleSet(projectId, Date.now());
    await this.store.ensureRules(projectId, builtin.rules);
    await this.store.ensureFamilySettings(projectId, builtin.familySettings);
    for (const stored of builtin.rules) {
      await this.store.updateRule(projectId, stored.rule.id, stored.rule);
    }
    for (const [owner, settings] of Object.entries(builtin.familySettings)) {
      await this.store.putFamilySettings(projectId, owner, settings);
    }
    return this.getDocument(projectId);
  }
}

function assertCanonicalValid(rule: Rule): void {
  const result = validateRule(rule, RULE_CAPABILITIES);
  if (!result.valid) {
    throw new Error(`Invalid rule configuration: ${result.errors.join('; ')}`);
  }
}
