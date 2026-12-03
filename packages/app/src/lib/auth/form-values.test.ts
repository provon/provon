import { describe, expect, it } from 'vitest';
import { normalizeCallbackUrl, normalizeEmail, normalizeRequiredString } from './form-values';

describe('form value normalization', () => {
  describe('normalizeEmail', () => {
    it('trims and lowercases a valid email', () => {
      expect(normalizeEmail('  User@Example.COM  ')).toBe('user@example.com');
    });

    it('rejects missing or invalid values', () => {
      expect(normalizeEmail('')).toBeNull();
      expect(normalizeEmail('not-an-email')).toBeNull();
      expect(normalizeEmail(null)).toBeNull();
      expect(normalizeEmail(42)).toBeNull();
    });
  });

  describe('normalizeRequiredString', () => {
    it('trims non-empty strings', () => {
      expect(normalizeRequiredString('  value  ')).toBe('value');
    });

    it('rejects empty or non-string values', () => {
      expect(normalizeRequiredString('   ')).toBeNull();
      expect(normalizeRequiredString('')).toBeNull();
      expect(normalizeRequiredString(null)).toBeNull();
      expect(normalizeRequiredString(undefined)).toBeNull();
    });
  });

  describe('normalizeCallbackUrl', () => {
    it('normalizes safe internal paths', () => {
      expect(normalizeCallbackUrl('/projects/example')).toBe('/projects/example');
      expect(normalizeCallbackUrl('//attacker.example/projects')).toBeNull();
    });

    it('rejects non-string values', () => {
      expect(normalizeCallbackUrl(null)).toBeNull();
      expect(normalizeCallbackUrl(123)).toBeNull();
    });
  });
});
