import { describe, expect, it } from 'vitest';
import { applyFamilySettingsPatch, applyRulePatch, withRuleEnabled } from './patch.js';
import { isRule, isRuleFamilySettings, type Rule } from './rule.js';

const baseRule: Rule = {
  id: 'rule-1',
  key: 'pii',
  enabled: true,
  trigger: 'model_request_pre',
  evaluators: [{ kind: 'deterministic', detector: 'pii' }],
  adjudication: { failPolicy: 'closed' },
  actions: [{ verb: 'enforce', decision: 'deny' }],
  extensions: { note: 'keep me', nested: { a: 1 } },
} as Rule;

describe('applyRulePatch', () => {
  it('patches scalar fields and flips enabled without mutating the base', () => {
    const patched = applyRulePatch(baseRule, { enabled: false });
    expect(patched.enabled).toBe(false);
    expect(baseRule.enabled).toBe(true);
    expect(patched.id).toBe('rule-1');
    expect(patched.key).toBe('pii');
  });

  it('preserves unknown top-level fields and unrelated extension keys', () => {
    const withUnknown = { ...baseRule, futureField: { keep: true } } as Rule;
    const patched = applyRulePatch(withUnknown, { enabled: false });
    expect((patched as Record<string, unknown>).futureField).toEqual({ keep: true });
    expect(patched.extensions).toMatchObject({ note: 'keep me', nested: { a: 1 } });
  });

  it('merges extension bags key-by-key (shallow; nested values replace)', () => {
    const patched = applyRulePatch(baseRule, {
      extensions: { priority: 3, nested: { b: 2 } },
    });
    expect(patched.extensions).toEqual({
      note: 'keep me',
      nested: { b: 2 },
      priority: 3,
    });
  });

  it('replaces whole collections when the patch supplies them', () => {
    const evaluators = [{ kind: 'llm', task: 'review' as const }];
    const patched = applyRulePatch(baseRule, { evaluators });
    expect(patched.evaluators).toBe(evaluators);
  });

  it('withRuleEnabled is a pure enabled switch', () => {
    expect(withRuleEnabled(baseRule, false).enabled).toBe(false);
    expect(baseRule.enabled).toBe(true);
  });
});

describe('applyFamilySettingsPatch', () => {
  it('merges neutral scalars and preserves extension keys', () => {
    const current = {
      globalMode: 'audit',
      failurePolicy: 'ask',
      extensions: { parallelChecks: true, legacy: 1 },
    };
    const patched = applyFamilySettingsPatch(current, { globalMode: 'enforce' });
    expect(patched.globalMode).toBe('enforce');
    expect(patched.failurePolicy).toBe('ask');
    expect(patched.extensions).toEqual({ parallelChecks: true, legacy: 1 });
  });

  it('merges scheduling bags without dropping existing keys', () => {
    const patched = applyFamilySettingsPatch(
      { scheduling: { enabled: true, budgetMs: 1000 } },
      { scheduling: { budgetMs: 2000, scope: 'all' } },
    );
    expect(patched.scheduling).toEqual({ enabled: true, budgetMs: 2000, scope: 'all' });
  });

  it('keeps an evidence capture value verbatim', () => {
    const evidenceCapture = { actions: ['block'], includeFailed: true };
    const patched = applyFamilySettingsPatch({}, { evidenceCapture });
    expect(patched.evidenceCapture).toEqual(evidenceCapture);
  });
});

describe('rule guards', () => {
  it('accepts a well-formed rule and rejects malformed values', () => {
    expect(isRule(baseRule)).toBe(true);
    expect(isRule(null)).toBe(false);
    expect(isRule({ id: 'x' })).toBe(false);
    expect(isRule({ ...baseRule, actions: 'nope' })).toBe(false);
  });

  it('accepts any record as family settings but rejects non-objects', () => {
    expect(isRuleFamilySettings({ globalMode: 'off' })).toBe(true);
    expect(isRuleFamilySettings(null)).toBe(false);
    expect(isRuleFamilySettings('off')).toBe(false);
  });
});
