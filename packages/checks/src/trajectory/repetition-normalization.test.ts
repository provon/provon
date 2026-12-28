import { describe, it, expect } from 'vitest';
import { normalizeForRepetition } from './repetition-normalization.js';

describe('normalizeForRepetition', () => {
  it('folds a markdown link to its anchor text', () => {
    const out = normalizeForRepetition(
      'See the [pricing page](https://example.com/pricing) for details.',
    );
    expect(out).not.toContain('https://');
    expect(out).toContain('pricing page');
  });

  it('strips a bare URL', () => {
    const out = normalizeForRepetition('The source is https://example.com/article?x=1 here.');
    expect(out).not.toContain('https://');
    expect(out).toContain('source');
  });

  it('counts a cited phrase once across prose, anchor, and encoded target', () => {
    const text =
      "I searched for 'apple stock'. See [apple stock](https://example.com/?q=apple+stock) now.";
    const out = normalizeForRepetition(text);
    const occurrences = (out.match(/apple stock/g) ?? []).length;
    expect(occurrences).toBe(2); // prose mention + anchor; encoded target removed
  });

  it('returns empty string for null or undefined', () => {
    expect(normalizeForRepetition(null)).toBe('');
    expect(normalizeForRepetition(undefined)).toBe('');
  });
});
