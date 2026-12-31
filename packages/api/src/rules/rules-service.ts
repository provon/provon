import type { RuleStore } from '@provon/rules';
import { assertGuardrailPluginAction } from '@provon/guardrails/catalog';
import { normalizeGuardrailConfig } from '@provon/guardrails/config';
import {
  canonicalToGuardrailRule,
  ENFORCE_OWNER,
  familySettingsToGuardrailConfig,
  guardrailConfigToFamilySettings,
  guardrailRuleToCanonical,
} from '@provon/guardrails/rule-projection';
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import type { CheckRule } from '@provon/checks/rules/definitions';
import { GUIDE_OWNER } from '@provon/checks/rules/projection';
import { projectBuiltinGuideRule } from './guide-rule-store-adapter.js';
import { canonicalToMemoryRule, LEARN_OWNER } from '@provon/memory/projection';
import type { MemoryRule, MemoryRuleConfiguration } from '@provon/memory';
import { buildBuiltinRuleSet, provisionProjectRules } from './builtin-rules.js';
import {
  applyEnforceRulePatch,
  applyGuideRulePatch,
  applyLearnRulePatch,
  assertCanonicalRule as assertCanonicalValid,
  ruleFamilyHandler,
} from './rule-family-handlers.js';

export interface RulesDocument {
  enforce: {
    settings: GuardrailConfig;
    rules: GuardrailRule[];
  };
  guide: {
    rules: CheckRule[];
  };
  learn: {
    rules: MemoryRule[];
  };
}

export interface EnforceRulePatch {
  enabled?: boolean;
  priority?: number | null;
  config?: Record<string, unknown>;
  expectedRevision?: number;
}

export interface GuideRulePatch {
  status?: 'enabled' | 'disabled';
  configuration?: Record<string, unknown>;
  expectedRevision?: number;
}

export interface LearnRulePatch {
  status?: 'enabled' | 'disabled';
  configuration?: Partial<MemoryRuleConfiguration>;
  expectedRevision?: number;
}

export class RulesService {
  constructor(private readonly store: RuleStore) {}

  /** Provisions built-ins on first open and returns the three family views. */
  async getDocument(projectId: string): Promise<RulesDocument> {
    await provisionProjectRules(this.store, projectId);
    const [enforce, guide, learn, family] = await Promise.all([
      this.store.listRules(projectId, { owner: ENFORCE_OWNER }),
      this.store.listRules(projectId, { owner: GUIDE_OWNER }),
      this.store.listRules(projectId, { owner: LEARN_OWNER }),
      this.store.getFamilySettings(projectId, ENFORCE_OWNER),
    ]);
    return {
      enforce: {
        settings: family
          ? familySettingsToGuardrailConfig(family)
          : familySettingsToGuardrailConfig({}),
        rules: enforce.map((entry) => canonicalToGuardrailRule(entry.rule)),
      },
      guide: {
        rules: guide.map(projectBuiltinGuideRule).filter((rule) => rule !== null),
      },
      learn: {
        rules: learn.map((entry) => canonicalToMemoryRule(entry.rule)),
      },
    };
  }

  async getRuleView(projectId: string, ruleId: string) {
    const entry = await this.store.getRule(projectId, ruleId);
    if (!entry) return null;
    const handler = ruleFamilyHandler(entry.owner);
    const rule = handler ? handler.project(entry) : entry.rule;
    if (rule === null) return null;
    return {
      owner: entry.owner,
      revision: entry.revision,
      rule,
    };
  }

  /** Registry-driven patch dispatch used by the HTTP routes. */
  async patchFamilyRule(
    projectId: string,
    ruleId: string,
    owner: string,
    patch: unknown,
  ): Promise<{ revision: number; rule: unknown } | null> {
    const handler = ruleFamilyHandler(owner);
    if (!handler) return null;
    return handler.applyPatch(this.store, projectId, ruleId, patch);
  }

  async patchEnforceRule(
    projectId: string,
    ruleId: string,
    patch: EnforceRulePatch,
  ): Promise<{ revision: number; rule: GuardrailRule } | null> {
    return applyEnforceRulePatch(this.store, projectId, ruleId, patch);
  }

  async patchGuideRule(
    projectId: string,
    ruleId: string,
    patch: GuideRulePatch,
  ): Promise<{ revision: number; rule: CheckRule } | null> {
    return applyGuideRulePatch(this.store, projectId, ruleId, patch);
  }

  async patchLearnRule(
    projectId: string,
    ruleId: string,
    patch: LearnRulePatch,
  ): Promise<{ revision: number; rule: MemoryRule } | null> {
    return applyLearnRulePatch(this.store, projectId, ruleId, patch);
  }

  async putEnforceSettings(projectId: string, config: GuardrailConfig): Promise<GuardrailConfig> {
    const normalized = normalizeGuardrailConfig(config);
    await this.store.putFamilySettings(
      projectId,
      ENFORCE_OWNER,
      guardrailConfigToFamilySettings(normalized),
    );
    return normalized;
  }

  /**
   * Replaces the whole guardrails profile: family settings plus every
   * submitted rule. Built-in rule rows are immutable catalog identities, so
   * rules absent from the submitted profile are disabled rather than deleted
   * (the runtime effect matches dropping the old config_json plugin entry).
   */
  async replaceEnforceProfile(
    projectId: string,
    profile: { settings: GuardrailConfig; rules: readonly GuardrailRule[] },
  ): Promise<RulesDocument> {
    await provisionProjectRules(this.store, projectId);
    await this.putEnforceSettings(projectId, profile.settings);

    const incomingById = new Map(profile.rules.map((rule) => [rule.id, rule]));
    const storedRules = await this.store.listRules(projectId, { owner: ENFORCE_OWNER });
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
