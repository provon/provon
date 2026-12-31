import { describe, expect, it } from 'vitest';
import { validateRule } from '@provon/rules';
import { GUARDRAIL_CATALOG } from '@provon/guardrails/catalog';
import { BUILTIN_CHECK_RULES } from '@provon/checks/rules/definitions';
import { buildBuiltinRuleSet } from './builtin-rules.js';
import { RULE_CAPABILITIES } from './capabilities.js';

const projectId = 'proj-builtin';
const now = 1_700_000_000_000;

describe('buildBuiltinRuleSet', () => {
  const builtin = buildBuiltinRuleSet(projectId, now);

  it('covers every enforce plugin, built-in guide rule, and the learn policy', () => {
    const enforceRules = builtin.rules.filter((r) => r.owner === 'enforce');
    const guideRules = builtin.rules.filter((r) => r.owner === 'guide');
    const learnRules = builtin.rules.filter((r) => r.owner === 'learn');
    expect(enforceRules).toHaveLength(GUARDRAIL_CATALOG.length);
    expect(guideRules).toHaveLength(BUILTIN_CHECK_RULES.length);
    expect(learnRules).toHaveLength(1);
    expect(GUARDRAIL_CATALOG.length).toBe(17);
  });

  it('validates every assembled rule against the composition registry', () => {
    for (const stored of builtin.rules) {
      const result = validateRule(stored.rule, RULE_CAPABILITIES);
      expect(result.valid, `${stored.owner}/${stored.rule.key}: ${result.errors.join('; ')}`).toBe(
        true,
      );
    }
  });

  it('enables only the curated high-precision enforce seeds and keeps guide enabled', () => {
    const enforceRules = builtin.rules.filter((r) => r.owner === 'enforce');
    const enabled = enforceRules.filter((r) => r.rule.enabled === true).map((r) => r.rule.key);
    expect(enabled.sort()).toEqual(
      ['provon.guard.secret-leak', 'provon.guard.tool-call-denylist'].sort(),
    );
    // Every other enforce plugin stays opt-in.
    expect(
      enforceRules.filter((r) => r.rule.enabled !== true).every((r) => r.rule.enabled === false),
    ).toBe(true);
    const guideRules = builtin.rules.filter((r) => r.owner === 'guide');
    expect(guideRules.every((r) => r.rule.enabled === true)).toBe(true);
  });

  it('seeds the denylist with a validated catastrophic-command baseline', () => {
    const denylist = builtin.rules.find(
      (r) => r.owner === 'enforce' && r.rule.key === 'provon.guard.tool-call-denylist',
    );
    const params = denylist?.rule.evaluators.find((e) => e.kind === 'deterministic')?.params as
      | { rules?: unknown[] }
      | undefined;
    expect(Array.isArray(params?.rules)).toBe(true);
    expect(
      (params?.rules ?? []).some((rule) => (rule as { op?: string }).op === 'shell_dangerous'),
    ).toBe(true);
  });

  it('gives each rule a stable key and a project-scoped id', () => {
    const keys = builtin.rules.map((r) => `${r.owner}:${r.rule.key}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const stored of builtin.rules) {
      expect(stored.rule.id).toBeTruthy();
      expect(stored.rule.key).toBeTruthy();
      expect(stored.revision).toBe(1);
    }
    const fileNaming = builtin.rules.find(
      (r) => r.owner === 'guide' && r.rule.key === 'file-naming',
    );
    expect(fileNaming?.rule.id.startsWith('ckrl')).toBe(true);
  });

  it('provides empty default family settings for every owner', () => {
    // Enforce posture is per-rule; family records stay empty settings slots.
    expect(builtin.familySettings['enforce']).toEqual({});
    expect(builtin.familySettings['guide']).toEqual({});
    expect(builtin.familySettings['learn']).toEqual({});
  });

  it('is deterministic for the same project and timestamp', () => {
    expect(buildBuiltinRuleSet(projectId, now)).toEqual(builtin);
  });
});
