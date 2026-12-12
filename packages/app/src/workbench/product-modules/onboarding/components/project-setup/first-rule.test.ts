import { describe, expect, it } from 'vitest';
import { GUARDRAIL_PROFILE_SCHEMA, type GuardrailProfile } from '@provon/guardrails/profile';
import {
  existingWordTerms,
  firstRuleSample,
  parsePolicyTerms,
  withFirstWordListRule,
} from './first-rule';

describe('parsePolicyTerms', () => {
  it('splits on commas, semicolons and newlines and dedupes', () => {
    expect(parsePolicyTerms('confidential, secret; internal\nconfidential')).toEqual([
      'confidential',
      'secret',
      'internal',
    ]);
  });

  it('drops empty and whitespace-only entries', () => {
    expect(parsePolicyTerms('  , one,, ')).toEqual(['one']);
  });
});

describe('withFirstWordListRule', () => {
  it('creates an enforcing word_list rule on an empty profile', () => {
    const profile = withFirstWordListRule(null, ['confidential']);
    expect(profile).toEqual({
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: 'enforce',
      rules: [
        {
          rule: 'word_list',
          enabled: true,
          action: 'block',
          params: { words: ['confidential'], maxEditDistance: 1 },
        },
      ],
    });
  });

  it('preserves unrelated rules, replaces a prior word_list rule and keeps the global mode', () => {
    const existing: GuardrailProfile = {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: 'audit',
      rules: [
        { rule: 'secret_leak', enabled: true, action: 'block', params: {} },
        {
          rule: 'word_list',
          enabled: true,
          action: 'audit',
          params: { words: 'old-term', maxEditDistance: 0 },
        },
      ],
    };
    const next = withFirstWordListRule(existing, ['new-term']);
    expect(next.mode).toBe('audit');
    expect(next.rules.map((rule) => rule.rule)).toEqual(['secret_leak', 'word_list']);
    const wordList = next.rules.find((rule) => rule.rule === 'word_list');
    expect(wordList?.action).toBe('block');
    expect(wordList?.params.words).toEqual(['new-term']);
    // A configured exact match must not become fuzzy just because the first-rule
    // card saved a new term.
    expect(wordList?.params.maxEditDistance).toBe(0);
  });

  it('keeps a configured fuzzy distance of 2', () => {
    const profile = withFirstWordListRule(
      {
        schema: GUARDRAIL_PROFILE_SCHEMA,
        mode: 'enforce',
        rules: [
          {
            rule: 'word_list',
            enabled: true,
            action: 'block',
            params: { words: ['old-term'], maxEditDistance: 2 },
          },
        ],
      },
      ['new-term'],
    );
    expect(profile.rules[0]?.params.maxEditDistance).toBe(2);
  });

  it('defaults the fuzzy distance when the existing value is missing or invalid', () => {
    for (const params of [{ words: ['old-term'] }, { words: ['old-term'], maxEditDistance: 3 }]) {
      const profile = withFirstWordListRule(
        {
          schema: GUARDRAIL_PROFILE_SCHEMA,
          mode: 'enforce',
          rules: [{ rule: 'word_list', enabled: true, action: 'block', params }],
        },
        ['new-term'],
      );
      expect(profile.rules[0]?.params.maxEditDistance).toBe(1);
    }
  });

  it('does not promote an off project to enforce', () => {
    const existing: GuardrailProfile = {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: 'off',
      rules: [],
    };
    expect(withFirstWordListRule(existing, ['confidential']).mode).toBe('off');
  });
});

describe('existingWordTerms', () => {
  it('reads a comma string and an array', () => {
    expect(
      existingWordTerms({
        schema: GUARDRAIL_PROFILE_SCHEMA,
        mode: 'enforce',
        rules: [{ rule: 'word_list', enabled: true, action: 'block', params: { words: 'a, b' } }],
      }),
    ).toEqual(['a', 'b']);
    expect(
      existingWordTerms({
        schema: GUARDRAIL_PROFILE_SCHEMA,
        mode: 'enforce',
        rules: [{ rule: 'word_list', enabled: true, action: 'block', params: { words: ['c'] } }],
      }),
    ).toEqual(['c']);
    expect(existingWordTerms(null)).toEqual([]);
  });
});

describe('firstRuleSample', () => {
  it('builds a tool-call sample containing the term', () => {
    const sample = firstRuleSample('confidential');
    expect(sample.toolName).toBe('send_email');
    expect(JSON.stringify(sample.arguments)).toContain('confidential');
  });
});
