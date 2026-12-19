import { describe, expect, it } from 'vitest';
import { validateRule } from '@provon/rules';
import { GUARDRAIL_CATALOG } from '@provon/guardrails/catalog';
import { BUILTIN_DIAGNOSTIC_RULES } from '@provon/diagnostics/rules/definitions';
import { buildBuiltinRuleSet } from './builtin-rules.js';
import { RULE_CAPABILITIES } from './capabilities.js';

const projectId = 'proj-builtin';
const now = 1_700_000_000_000;

describe('buildBuiltinRuleSet', () => {
  const builtin = buildBuiltinRuleSet(projectId, now);

  it('covers every guardrail plugin and all five diagnosis families', () => {
    const guardrailRules = builtin.rules.filter((r) => r.owner === 'guardrails');
    const diagnosis = builtin.rules.filter((r) => r.owner === 'diagnosis');
    expect(guardrailRules).toHaveLength(GUARDRAIL_CATALOG.length);
    expect(diagnosis).toHaveLength(BUILTIN_DIAGNOSTIC_RULES.length);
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

  it('enables only the curated high-precision guardrail seeds and keeps diagnosis enabled', () => {
    const guardrailRules = builtin.rules.filter((r) => r.owner === 'guardrails');
    const enabled = guardrailRules.filter((r) => r.rule.enabled === true).map((r) => r.rule.key);
    expect(enabled.sort()).toEqual(
      ['provon.guard.secret-leak', 'provon.guard.tool-call-denylist'].sort(),
    );
    // Every other guardrail plugin stays opt-in.
    expect(
      guardrailRules.filter((r) => r.rule.enabled !== true).every((r) => r.rule.enabled === false),
    ).toBe(true);
    const diagnosis = builtin.rules.filter((r) => r.owner === 'diagnosis');
    expect(diagnosis.every((r) => r.rule.enabled === true)).toBe(true);
  });

  it('seeds the denylist with a validated catastrophic-command baseline', () => {
    const denylist = builtin.rules.find(
      (r) => r.owner === 'guardrails' && r.rule.key === 'provon.guard.tool-call-denylist',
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
    const safety = builtin.rules.find((r) => r.rule.key === 'safety');
    expect(safety?.rule.id.startsWith('dgrl')).toBe(true);
  });

  it('provides empty default family settings for both owners', () => {
    // Project-wide guardrail mode was removed; guardrail posture is per-rule.
    expect(builtin.familySettings['guardrails']).toEqual({});
    expect(builtin.familySettings['diagnosis']).toEqual({});
  });

  it('is deterministic for the same project and timestamp', () => {
    expect(buildBuiltinRuleSet(projectId, now)).toEqual(builtin);
  });
});
