import { describe, expect, it } from 'vitest';
import {
  joinCommaTags,
  joinLineTags,
  normalizeTags,
  parseTagList,
  splitTagTokens,
} from './tag-input';
import {
  clampWholeNumber,
  formatPercent,
  parseWholeNumber,
  roundUnitRatio,
} from './number-control';

describe('tag list helpers', () => {
  it('splits on commas and line breaks and trims whitespace', () => {
    expect(splitTagTokens('a, b\nc ,\nd')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('deduplicates case-insensitively while keeping first casing', () => {
    expect(normalizeTags(['OpenAI', 'openai', 'AWS', 'aws', ' Aws '])).toEqual(['OpenAI', 'AWS']);
  });

  it('parses arrays and strings into normalized tags', () => {
    expect(parseTagList('internal-only, do-not-share')).toEqual(['internal-only', 'do-not-share']);
    expect(parseTagList(['a', ' a ', '', 'b'])).toEqual(['a', 'b']);
    expect(parseTagList(null)).toEqual([]);
    expect(parseTagList(undefined)).toEqual([]);
  });

  it('joins back in the wire formats each surface expects', () => {
    expect(joinCommaTags(['a', 'b'])).toBe('a, b');
    expect(joinLineTags(['a', 'b'])).toBe('a\nb');
  });
});

describe('number control helpers', () => {
  it('parses only whole numbers', () => {
    expect(parseWholeNumber('12')).toBe(12);
    expect(parseWholeNumber(' 3 ')).toBe(3);
    expect(parseWholeNumber('')).toBeNull();
    expect(parseWholeNumber('1.5')).toBeNull();
    expect(parseWholeNumber('abc')).toBeNull();
  });

  it('clamps integers into range', () => {
    expect(clampWholeNumber(3, 1, 10)).toBe(3);
    expect(clampWholeNumber(0, 1, 10)).toBe(1);
    expect(clampWholeNumber(99, 1, 10)).toBe(10);
    expect(clampWholeNumber(2.9, 1, 10)).toBe(2);
  });

  it('rounds unit ratios to slider steps and formats percent', () => {
    expect(roundUnitRatio(0.37)).toBe(0.35);
    expect(roundUnitRatio(0.5)).toBe(0.5);
    expect(formatPercent(0.5)).toBe('50%');
    expect(formatPercent(0.253)).toBe('25%');
  });
});
