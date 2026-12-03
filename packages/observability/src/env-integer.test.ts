import { describe, expect, it } from 'vitest';
import { integer, nonNegativeInteger, optionalString, positiveInteger } from './env-integer.js';

describe('optionalString', () => {
  it('trims and returns non-empty strings', () => {
    expect(optionalString({ A: '  hi ' }, 'A')).toBe('hi');
  });
  it('returns undefined for absent, null, non-string, or blank values', () => {
    expect(optionalString({}, 'A')).toBeUndefined();
    expect(optionalString({ A: null }, 'A')).toBeUndefined();
    expect(optionalString({ A: 42 }, 'A')).toBeUndefined();
    expect(optionalString({ A: '   ' }, 'A')).toBeUndefined();
  });
});

describe('integer', () => {
  it('returns default for absent, null, or empty string without an issue', () => {
    const issues: string[] = [];
    expect(integer({}, 'A', 7, 0, 'bad', issues)).toBe(7);
    expect(integer({ A: null }, 'A', 7, 0, 'bad', issues)).toBe(7);
    expect(integer({ A: '' }, 'A', 7, 0, 'bad', issues)).toBe(7);
    expect(issues).toHaveLength(0);
  });

  it('accepts numeric strings and real numbers', () => {
    const issues: string[] = [];
    expect(integer({ A: '42' }, 'A', 7, 0, 'bad', issues)).toBe(42);
    expect(integer({ A: 42 }, 'A', 7, 0, 'bad', issues)).toBe(42);
    expect(issues).toHaveLength(0);
  });

  it('pushes issue and returns default for non-numeric, fractional, or below-min values', () => {
    const issues: string[] = [];
    expect(integer({ A: 'x' }, 'A', 7, 0, 'not-a-number', issues)).toBe(7);
    expect(integer({ A: '3.5' }, 'A', 7, 0, 'not-integer', issues)).toBe(7);
    expect(integer({ A: -1 }, 'A', 7, 0, 'below-min', issues)).toBe(7);
    expect(issues).toEqual(['not-a-number', 'not-integer', 'below-min']);
  });
});

describe('positiveInteger', () => {
  it('rejects zero and negatives with the positive message', () => {
    const issues: string[] = [];
    expect(positiveInteger({ PROVON_X: '0' }, 'PROVON_X', 5, issues)).toBe(5);
    expect(positiveInteger({ PROVON_X: '-3' }, 'PROVON_X', 5, issues)).toBe(5);
    expect(issues).toEqual([
      'PROVON_X: must be a positive integer',
      'PROVON_X: must be a positive integer',
    ]);
  });
});

describe('nonNegativeInteger', () => {
  it('accepts zero but rejects negatives', () => {
    const issues: string[] = [];
    expect(nonNegativeInteger({ PROVON_Y: '0' }, 'PROVON_Y', 2, issues)).toBe(0);
    expect(nonNegativeInteger({ PROVON_Y: '-1' }, 'PROVON_Y', 2, issues)).toBe(2);
    expect(issues).toEqual(['PROVON_Y: must be a non-negative integer']);
  });
});
