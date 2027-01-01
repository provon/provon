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
import { newGuideId, normalizeGuideConfiguration, type Guide } from '@provon/guides/definitions';
import { GUIDE_BINDING_ID, GUIDE_OWNER, guideToCanonical } from '@provon/guides/projection';
import { projectGuide } from './guide-store-adapter.js';
import { canonicalToMemoryRule, LEARN_OWNER } from '@provon/memory/projection';
import type { MemoryRule, MemoryRuleConfiguration } from '@provon/memory';
import { buildBuiltinRuleSet, provisionOrganizationRules } from './builtin-rules.js';
import {
  applyEnforceRulePatch,
  applyGuidePatch,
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
    rules: Guide[];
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

export interface GuidePatch {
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
  async getDocument(orgId: string): Promise<RulesDocument> {
    await provisionOrganizationRules(this.store, orgId);
    const [enforce, guide, learn, family] = await Promise.all([
      this.store.listRules(orgId, { owner: ENFORCE_OWNER }),
      this.store.listRules(orgId, { owner: GUIDE_OWNER }),
      this.store.listRules(orgId, { owner: LEARN_OWNER }),
      this.store.getFamilySettings(orgId, ENFORCE_OWNER),
    ]);
    return {
      enforce: {
        settings: family
          ? familySettingsToGuardrailConfig(family)
          : familySettingsToGuardrailConfig({}),
        rules: enforce.map((entry) => canonicalToGuardrailRule(entry.rule)),
      },
      guide: {
        rules: guide.map(projectGuide).filter((rule) => rule !== null),
      },
      learn: {
        rules: learn.map((entry) => canonicalToMemoryRule(entry.rule)),
      },
    };
  }

  async getRuleView(orgId: string, ruleId: string) {
    const entry = await this.store.getRule(orgId, ruleId);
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
    orgId: string,
    ruleId: string,
    owner: string,
    patch: unknown,
  ): Promise<{ revision: number; rule: unknown } | null> {
    const handler = ruleFamilyHandler(owner);
    if (!handler) return null;
    return handler.applyPatch(this.store, orgId, ruleId, patch);
  }

  async patchEnforceRule(
    orgId: string,
    ruleId: string,
    patch: EnforceRulePatch,
  ): Promise<{ revision: number; rule: GuardrailRule } | null> {
    return applyEnforceRulePatch(this.store, orgId, ruleId, patch);
  }

  async patchGuide(
    orgId: string,
    ruleId: string,
    patch: GuidePatch,
  ): Promise<{ revision: number; rule: Guide } | null> {
    return applyGuidePatch(this.store, orgId, ruleId, patch);
  }

  /** Creates a custom guide from user-authored title, instruction, and scope. */
  async createCustomGuide(
    orgId: string,
    configuration: unknown,
  ): Promise<{ revision: number; rule: Guide }> {
    await provisionOrganizationRules(this.store, orgId);
    const normalized = normalizeGuideConfiguration('custom', configuration);
    const id = newGuideId();
    const canonical = guideToCanonical({
      id,
      key: 'custom',
      status: 'enabled',
      configuration: normalized,
    });
    assertCanonicalValid(canonical);
    const now = Date.now();
    await this.store.ensureRules(orgId, [
      {
        owner: GUIDE_OWNER,
        bindingId: GUIDE_BINDING_ID,
        rule: canonical,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    const stored = await this.store.getRule(orgId, id);
    const guide = projectGuide(stored);
    if (!stored || !guide) throw new Error('Custom guide was not persisted');
    return { revision: stored.revision, rule: guide };
  }

  /** Deletes a custom guide; built-in guides can only be disabled. */
  async deleteCustomGuide(
    orgId: string,
    ruleId: string,
  ): Promise<'deleted' | 'not_found' | 'builtin'> {
    const current = await this.store.getRule(orgId, ruleId);
    const guide = projectGuide(current);
    if (!current || !guide) return 'not_found';
    if (guide.key !== 'custom') return 'builtin';
    return (await this.store.deleteRule(orgId, ruleId)) ? 'deleted' : 'not_found';
  }

  async patchLearnRule(
    orgId: string,
    ruleId: string,
    patch: LearnRulePatch,
  ): Promise<{ revision: number; rule: MemoryRule } | null> {
    return applyLearnRulePatch(this.store, orgId, ruleId, patch);
  }

  async putEnforceSettings(orgId: string, config: GuardrailConfig): Promise<GuardrailConfig> {
    const normalized = normalizeGuardrailConfig(config);
    await this.store.putFamilySettings(
      orgId,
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
    orgId: string,
    profile: { settings: GuardrailConfig; rules: readonly GuardrailRule[] },
  ): Promise<RulesDocument> {
    await provisionOrganizationRules(this.store, orgId);
    await this.putEnforceSettings(orgId, profile.settings);

    const incomingById = new Map(profile.rules.map((rule) => [rule.id, rule]));
    const storedRules = await this.store.listRules(orgId, { owner: ENFORCE_OWNER });
    for (const entry of storedRules) {
      const current = canonicalToGuardrailRule(entry.rule);
      const next = incomingById.get(current.id);
      if (next) {
        if (next.config) assertGuardrailPluginAction(next.id, next.config);
        const canonical = guardrailRuleToCanonical(next);
        assertCanonicalValid(canonical);
        await this.store.updateRule(orgId, entry.rule.id, canonical);
      } else if (current.enabled) {
        const disabled = guardrailRuleToCanonical({ ...current, enabled: false });
        assertCanonicalValid(disabled);
        await this.store.updateRule(orgId, entry.rule.id, disabled);
      }
    }
    return this.getDocument(orgId);
  }

  /** Restores every built-in rule and family setting to its shipped default. */
  async reset(orgId: string): Promise<RulesDocument> {
    const builtin = buildBuiltinRuleSet(orgId, Date.now());
    await this.store.ensureRules(orgId, builtin.rules);
    await this.store.ensureFamilySettings(orgId, builtin.familySettings);
    for (const stored of builtin.rules) {
      await this.store.updateRule(orgId, stored.rule.id, stored.rule);
    }
    for (const [owner, settings] of Object.entries(builtin.familySettings)) {
      await this.store.putFamilySettings(orgId, owner, settings);
    }
    return this.getDocument(orgId);
  }
}
