import { describe, expect, it } from 'vitest';
import { boundedLevenshtein, normalizedText, similarityRatio } from './text-similarity.js';

describe('boundedLevenshtein', () => {
  it('returns zero for equal strings and the exact distance for close ones', () => {
    expect(boundedLevenshtein('contoso', 'contoso', 2)).toBe(0);
    expect(boundedLevenshtein('contso', 'contoso', 2)).toBe(1);
    expect(boundedLevenshtein('kitten', 'sitting', 3)).toBe(3);
  });

  it('short-circuits above the cap and on impossible length deltas', () => {
    expect(boundedLevenshtein('abc', 'abcdefgh', 2)).toBe(3);
    expect(boundedLevenshtein('a', 'abcdef', 1)).toBe(2);
  });

  it('normalises case and unicode before comparison', () => {
    expect(boundedLevenshtein(normalizedText('CONTOSO'), normalizedText('contoso'), 1)).toBe(0);
  });
});

describe('similarityRatio', () => {
  it('maps identity to 100 and distant strings toward 0', () => {
    expect(similarityRatio('same text', 'same text')).toBe(100);
    expect(similarityRatio('', '')).toBe(100);
    expect(similarityRatio('abc', 'xyz')).toBe(0);
  });

  it('scores one-edit differences proportionally', () => {
    const score = similarityRatio('contso', 'contoso');
    expect(score).toBeGreaterThan(80);
    expect(score).toBeLessThan(100);
  });
});
