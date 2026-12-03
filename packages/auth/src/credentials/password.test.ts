import { describe, expect, it } from 'vitest';
import { DEFAULT_PASSWORD_ITERATIONS, hashPassword, verifyPassword } from './password.js';

describe('password hashing', () => {
  it('uses a WebCrypto-compatible default iteration count', async () => {
    expect(DEFAULT_PASSWORD_ITERATIONS).toBeLessThanOrEqual(100_000);

    const credential = await hashPassword('correct horse battery staple');

    expect(credential.passwordIterations).toBe(DEFAULT_PASSWORD_ITERATIONS);
    await expect(verifyPassword('correct horse battery staple', credential)).resolves.toBe(true);
    await expect(verifyPassword('wrong horse battery staple', credential)).resolves.toBe(false);
  });
});
