import { describe, expect, it } from 'vitest';
import { normalizeOptionalString, normalizeRequiredString } from './workspace-form-input.js';

describe('normalizeOptionalString', () => {
  it('trims non-empty strings', () => {
    expect(normalizeOptionalString('  value  ')).toBe('value');
  });

  it('returns null for blank strings and non-strings', () => {
    expect(normalizeOptionalString('   ')).toBeNull();
    expect(normalizeOptionalString(null)).toBeNull();
    expect(normalizeOptionalString(42)).toBeNull();
  });
});

describe('normalizeRequiredString', () => {
  it('returns trimmed non-empty strings', () => {
    expect(normalizeRequiredString('  value  ')).toBe('value');
  });

  it('throws for blank strings and non-strings', () => {
    expect(() => normalizeRequiredString('   ')).toThrow(
      'Required string value is missing or blank',
    );
    expect(() => normalizeRequiredString(null)).toThrow(
      'Required string value is missing or blank',
    );
    expect(() => normalizeRequiredString(42)).toThrow('Required string value is missing or blank');
  });
});
