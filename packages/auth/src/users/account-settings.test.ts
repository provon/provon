import { describe, expect, it } from 'vitest';
import { normalizeAccountName, normalizeProfileImageUrl } from './account-settings.js';

describe('account settings normalization', () => {
  it('normalizes optional profile fields', () => {
    expect(normalizeAccountName('  Ada Lovelace  ')).toBe('Ada Lovelace');
    expect(normalizeAccountName('   ')).toBeNull();
    expect(normalizeProfileImageUrl(' https://example.com/avatar.png ')).toBe(
      'https://example.com/avatar.png',
    );
    expect(normalizeProfileImageUrl('')).toBeNull();
  });

  it('rejects unsafe or invalid profile image URLs', () => {
    expect(() => normalizeProfileImageUrl('not a url')).toThrow('valid URL');
    expect(() => normalizeProfileImageUrl('javascript:alert(1)')).toThrow('https URL');
    expect(() => normalizeProfileImageUrl('http://example.com/avatar.png')).toThrow('https URL');
    expect(() => normalizeProfileImageUrl('https://user:password@example.com/avatar.png')).toThrow(
      'without credentials',
    );
    expect(() => normalizeProfileImageUrl(`https://example.com/${'a'.repeat(2048)}`)).toThrow(
      '2048 characters or fewer',
    );
  });
});
