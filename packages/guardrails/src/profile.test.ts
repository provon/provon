import { describe, expect, it } from 'vitest';
import {
  GUARDRAIL_PROFILE_SCHEMA,
  parseGuardrailProfile,
  serializeGuardrailProfile,
} from './profile.js';

describe('parseGuardrailProfile', () => {
  it('fills entry defaults and orders rules by the catalog', () => {
    const profile = parseGuardrailProfile({
      schema: GUARDRAIL_PROFILE_SCHEMA,
      rules: [
        { rule: 'pii', action: 'transform', params: { categories: ['email'] } },
        { rule: 'structured_output', action: 'audit' },
      ],
    });

    expect(profile.rules.map((entry) => entry.rule)).toEqual(['pii', 'structured_output']);
    expect(profile.rules[0]).toEqual({
      rule: 'pii',
      enabled: true,
      action: 'transform',
      params: { categories: ['email'] },
    });
    expect(profile.rules[1]?.params).toEqual({});
  });

  it('accepts a missing schema as the current version and ignores legacy mode', () => {
    const profile = parseGuardrailProfile({ mode: 'enforce', rules: [] });
    expect(profile.schema).toBe(GUARDRAIL_PROFILE_SCHEMA);
    expect(profile).not.toHaveProperty('mode');
  });

  it('keeps disabled rules structural-only so drafts can be imported', () => {
    const profile = parseGuardrailProfile({
      rules: [{ rule: 'word_list', enabled: false, action: 'block', params: { words: [] } }],
    });
    expect(profile.rules[0]?.enabled).toBe(false);
  });

  it.each([
    [{}, 'rules'],
    [{ mode: 'on' }, 'rules'],
    [{ parallelChecks: 'yes', rules: [] }, 'parallelChecks'],
    [{ schema: 'provon.guardrails/v2', rules: [] }, 'schema'],
  ])('rejects malformed profiles at the failing path', (value, path) => {
    expect(() => parseGuardrailProfile(value)).toThrowError(expect.objectContaining({ path }));
  });

  it('ignores an invalid legacy mode instead of rejecting the profile', () => {
    expect(() => parseGuardrailProfile({ mode: 'on', rules: [] })).not.toThrow();
  });

  it('rejects unknown and duplicate rule types with an indexed path', () => {
    expect(() =>
      parseGuardrailProfile({
        rules: [{ rule: 'nope', action: 'audit' }],
      }),
    ).toThrowError(expect.objectContaining({ path: 'rules[0].rule' }));

    expect(() =>
      parseGuardrailProfile({
        rules: [
          { rule: 'pii', action: 'audit' },
          { rule: 'pii', action: 'block' },
        ],
      }),
    ).toThrowError(expect.objectContaining({ path: 'rules[1].rule' }));
  });

  it('rejects invalid action and params shapes', () => {
    expect(() =>
      parseGuardrailProfile({
        rules: [{ rule: 'pii', action: 'drop' }],
      }),
    ).toThrowError(expect.objectContaining({ path: 'rules[0].action' }));

    expect(() =>
      parseGuardrailProfile({
        rules: [{ rule: 'pii', action: 'audit', params: [] }],
      }),
    ).toThrowError(expect.objectContaining({ path: 'rules[0].params' }));
  });
});

describe('serializeGuardrailProfile', () => {
  it('emits a stable catalog-ordered document with a trailing newline and no mode', () => {
    const serialized = serializeGuardrailProfile({
      schema: GUARDRAIL_PROFILE_SCHEMA,
      rules: [
        { rule: 'pii', enabled: true, action: 'transform', params: { categories: ['email'] } },
        { rule: 'structured_output', enabled: false, action: 'audit', params: {} },
      ],
    });

    expect(serialized.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(serialized) as {
      schema: string;
      mode?: string;
      rules: Array<{ rule: string }>;
    };
    expect(parsed.schema).toBe(GUARDRAIL_PROFILE_SCHEMA);
    expect(parsed.mode).toBeUndefined();
    expect(parsed.rules.map((entry) => entry.rule)).toEqual(['pii', 'structured_output']);
    expect(parsed).not.toHaveProperty('parallelChecks');
  });

  it('round-trips parallel checks and rule parameters', () => {
    const original = parseGuardrailProfile({
      parallelChecks: true,
      rules: [
        {
          rule: 'semantic',
          enabled: false,
          action: 'audit',
          params: { policies: [{ id: 'policy-1' }] },
        },
      ],
    });
    expect(parseGuardrailProfile(JSON.parse(serializeGuardrailProfile(original)))).toEqual(
      original,
    );
  });
});
