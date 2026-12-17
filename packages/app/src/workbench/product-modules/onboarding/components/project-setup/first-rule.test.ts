import { describe, expect, it } from 'vitest';
import type { GuardrailRule } from '@provon/guardrails/types';
import {
  configuredMaxEditDistance,
  existingWordTerms,
  firstRuleDryRunRules,
  firstRuleSample,
  firstWordListConfig,
  firstWordListRule,
  parsePolicyTerms,
} from './first-rule';

function wordListRule(config: Record<string, unknown>, enabled = true): GuardrailRule {
  return { id: 'provon.guard.word-list', enabled, config };
}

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

describe('firstWordListRule', () => {
  it('finds the word-list plugin row by full plugin id', () => {
    const rules: GuardrailRule[] = [
      { id: 'provon.guard.pii', enabled: false },
      wordListRule({ action: 'block', words: ['a'] }),
    ];
    expect(firstWordListRule(rules)?.id).toBe('provon.guard.word-list');
    expect(firstWordListRule([])).toBeUndefined();
  });
});

describe('firstWordListConfig', () => {
  it('creates an enforcing word_list config with the default distance', () => {
    expect(firstWordListConfig(null, ['confidential'])).toEqual({
      action: 'block',
      words: ['confidential'],
      maxEditDistance: 1,
    });
  });

  it('replaces terms and forces block while preserving a configured distance', () => {
    const existing = wordListRule({
      action: 'audit',
      words: 'old-term',
      maxEditDistance: 0,
      other: 'keep',
    });
    const next = firstWordListConfig(existing, ['new-term']);
    expect(next.action).toBe('block');
    expect(next.words).toEqual(['new-term']);
    // A configured exact match must not become fuzzy just because the first-rule
    // card saved a new term.
    expect(next.maxEditDistance).toBe(0);
    expect(next.other).toBe('keep');
  });

  it('keeps a configured fuzzy distance of 2', () => {
    const config = firstWordListConfig(wordListRule({ maxEditDistance: 2 }), ['new-term']);
    expect(config.maxEditDistance).toBe(2);
  });

  it('defaults the fuzzy distance when the existing value is missing or invalid', () => {
    for (const config of [{ words: ['old-term'] }, { maxEditDistance: 3 }]) {
      expect(firstWordListConfig(wordListRule(config), ['new-term']).maxEditDistance).toBe(1);
    }
  });
});

describe('existingWordTerms', () => {
  it('reads a comma string and an array', () => {
    expect(existingWordTerms(wordListRule({ words: 'a, b' }))).toEqual(['a', 'b']);
    expect(existingWordTerms(wordListRule({ words: ['c'] }))).toEqual(['c']);
    expect(existingWordTerms(null)).toEqual([]);
  });
});

describe('configuredMaxEditDistance', () => {
  it('accepts only 0/1/2 and falls back to 1', () => {
    expect(configuredMaxEditDistance(wordListRule({ maxEditDistance: 0 }))).toBe(0);
    expect(configuredMaxEditDistance(wordListRule({ maxEditDistance: 2 }))).toBe(2);
    expect(configuredMaxEditDistance(wordListRule({ maxEditDistance: 9 }))).toBe(1);
    expect(configuredMaxEditDistance(undefined)).toBe(1);
  });
});

describe('firstRuleDryRunRules', () => {
  it('builds the profile-entry shape the dry-run endpoint expects', () => {
    expect(firstRuleDryRunRules(['confidential'], 1)).toEqual([
      {
        rule: 'word_list',
        enabled: true,
        action: 'block',
        params: { words: ['confidential'], maxEditDistance: 1 },
      },
    ]);
  });
});

describe('firstRuleSample', () => {
  it('builds a tool-call sample containing the term', () => {
    const sample = firstRuleSample('confidential');
    expect(sample.toolName).toBe('send_email');
    expect(JSON.stringify(sample.arguments)).toContain('confidential');
  });
});
