import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PASSWORD_ITERATIONS,
  WeakPasswordError,
  assertStrongEnoughPassword,
  hashPassword,
  verifyPassword,
} from './password.js';

describe('password hashing', () => {
  it('uses a WebCrypto-compatible default iteration count', async () => {
    expect(DEFAULT_PASSWORD_ITERATIONS).toBeLessThanOrEqual(100_000);

    const credential = await hashPassword('correct horse battery staple');

    expect(credential.passwordIterations).toBe(DEFAULT_PASSWORD_ITERATIONS);
    await expect(verifyPassword('correct horse battery staple', credential)).resolves.toBe(true);
    await expect(verifyPassword('wrong horse battery staple', credential)).resolves.toBe(false);
  });
});

describe('assertStrongEnoughPassword', () => {
  it('accepts passwords of at least 8 characters', () => {
    expect(assertStrongEnoughPassword('password123')).toBe('password123');
  });

  it.each(['short', '1234567', ''])(
    'rejects the too-short password %p with a typed error',
    (password) => {
      expect(() => assertStrongEnoughPassword(password)).toThrow(WeakPasswordError);
    },
  );

  it('rejects non-string passwords with a typed error', () => {
    expect(() => assertStrongEnoughPassword(undefined)).toThrow(WeakPasswordError);
    expect(() => assertStrongEnoughPassword(null)).toThrow(WeakPasswordError);
  });
});
