import { describe, expect, it } from 'vitest';
import { parseGuardrailProfile } from '@provon/guardrails/profile';
import { assertGuardrailRule, assertRuleCategories } from '@provon/guardrails/validation';
import { guardrailTemplates } from './guardrail-templates';

describe('guardrailTemplates', () => {
  it('uses unique ids and readable metadata', () => {
    const ids = guardrailTemplates.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const template of guardrailTemplates) {
      expect(template.name.length).toBeGreaterThan(0);
      expect(template.summary.length).toBeGreaterThan(0);
    }
  });

  it.each(guardrailTemplates.map((template) => [template.id, template] as const))(
    '%s is a valid guardrail profile',
    (_id, template) => {
      const parsed = parseGuardrailProfile(template.profile);
      expect(parsed.rules.length).toBeGreaterThan(0);
      for (const entry of parsed.rules) {
        if (!entry.enabled) continue;
        expect(() => assertGuardrailRule(entry.rule, entry.action, entry.params)).not.toThrow();
        expect(() => assertRuleCategories(entry.rule, entry.params)).not.toThrow();
      }
    },
  );

  it('does not carry a project-wide mode; each rule owns its action', () => {
    for (const template of guardrailTemplates) {
      expect((template.profile as Record<string, unknown>).mode).toBeUndefined();
    }
  });
});
