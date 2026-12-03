import { describe, expect, it } from 'vitest';
import { GUARDRAIL_PROFILE_SCHEMA, type GuardrailProfile } from '@provon/guardrails/profile';
import { diffGuardrailProfiles } from './guardrail-profile';

function profile(
  rules: GuardrailProfile['rules'],
  mode: GuardrailProfile['mode'] = 'audit',
  parallelChecks?: boolean,
): GuardrailProfile {
  return {
    schema: GUARDRAIL_PROFILE_SCHEMA,
    mode,
    ...(parallelChecks === undefined ? {} : { parallelChecks }),
    rules,
  };
}

describe('diffGuardrailProfiles', () => {
  it('classifies added, updated, unchanged and removed rules', () => {
    const diff = diffGuardrailProfiles(
      profile([
        { rule: 'pii', enabled: true, action: 'transform', params: { categories: ['email'] } },
        { rule: 'secret_leak', enabled: true, action: 'block', params: {} },
        { rule: 'word_list', enabled: true, action: 'block', params: { words: ['acme'] } },
      ]),
      profile([
        { rule: 'pii', enabled: true, action: 'block', params: { categories: ['email', 'iban'] } },
        { rule: 'secret_leak', enabled: true, action: 'block', params: {} },
        { rule: 'injection', enabled: true, action: 'audit', params: {} },
      ]),
    );

    expect(diff.added.map((entry) => entry.rule)).toEqual(['injection']);
    expect(diff.updated.map((entry) => entry.rule)).toEqual(['pii']);
    expect(diff.updated[0]?.actionChanged).toBe(true);
    expect(diff.updated[0]?.changedParamKeys).toEqual(['categories']);
    expect(diff.unchanged.map((entry) => entry.rule)).toEqual(['secret_leak']);
    expect(diff.removed.map((entry) => entry.rule)).toEqual(['word_list']);
  });

  it('detects mode and parallel-check changes', () => {
    const diff = diffGuardrailProfiles(profile([], 'off', false), profile([], 'audit', true));
    expect(diff.modeChanged).toBe(true);
    expect(diff.parallelChecksChanged).toBe(true);
  });

  it('ignores object key order when comparing params', () => {
    const diff = diffGuardrailProfiles(
      profile([
        {
          rule: 'semantic',
          enabled: false,
          action: 'audit',
          params: { policies: [{ id: 'a', model: 'm' }], threshold: 2 },
        },
      ]),
      profile([
        {
          rule: 'semantic',
          enabled: false,
          action: 'audit',
          params: { threshold: 2, policies: [{ model: 'm', id: 'a' }] },
        },
      ]),
    );
    expect(diff.updated).toEqual([]);
    expect(diff.unchanged.map((entry) => entry.rule)).toEqual(['semantic']);
  });

  it('reports enablement changes and nested list edits', () => {
    const diff = diffGuardrailProfiles(
      profile([
        {
          rule: 'pii',
          enabled: true,
          action: 'transform',
          params: { categories: ['email'], redactionMode: 'placeholder' },
        },
      ]),
      profile([
        {
          rule: 'pii',
          enabled: false,
          action: 'transform',
          params: { categories: ['email', 'phone_number'], redactionMode: 'placeholder' },
        },
      ]),
    );
    expect(diff.updated[0]?.enabledChanged).toBe(true);
    expect(diff.updated[0]?.changedParamKeys).toEqual(['categories']);
  });
});
