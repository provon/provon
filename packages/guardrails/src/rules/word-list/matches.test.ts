import { describe, expect, it } from 'vitest';
import { collectWordListMatches } from './matches.js';
import type { GuardrailRule } from '../../types.js';
const config = (overrides: Record<string, unknown> = {}): GuardrailRule['config'] => ({
  words: ['contoso', 'secret project'],
  ...overrides,
});

describe('collectWordListMatches', () => {
  it('matches terms case-insensitively at word boundaries only', () => {
    const matches = collectWordListMatches('CONTOSO is our vendor, not contoso2.', config());
    expect(matches.map((match) => match.value)).toEqual(['CONTOSO']);
  });

  it('matches multi-word phrases', () => {
    const matches = collectWordListMatches('the Secret Project roadmap leaked', config());
    expect(matches).toHaveLength(1);
    expect(matches[0]?.value).toBe('Secret Project');
  });

  it('catches single-character typos and spacer variants with the default fuzzy tier', () => {
    const typo = collectWordListMatches('we love contso here', config());
    expect(typo).toHaveLength(1);
    expect(typo[0]?.value).toBe('contso');

    const spaced = collectWordListMatches('c-o-n-t-o-s-o is not a match', config());
    // Spacer punctuation breaks the token shape beyond edit distance 1.
    expect(spaced).toHaveLength(0);
  });

  it('disables fuzzy matching at edit distance 0', () => {
    const matches = collectWordListMatches(
      'contso is a typo, contoso is exact',
      config({ words: ['contoso'], maxEditDistance: 0 }),
    );
    expect(matches.map((match) => match.value)).toEqual(['contoso']);
  });

  it('de-overlaps phrase and fuzzy token matches', () => {
    const matches = collectWordListMatches('the secret project is contoso', config());
    expect(matches.map((match) => match.value)).toEqual(['secret project', 'contoso']);
  });
});
