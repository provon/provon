import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from './secret-sealing.js';

describe('auth secret sealing', () => {
  it('round-trips only for the same namespace and scope', async () => {
    const encrypted = await encryptSecret({
      keyMaterial: 'runtime-secret',
      namespace: 'auth-oauth-account-tokens',
      scope: JSON.stringify(['user_1', 'github', 'account_1', 'refresh_token']),
      secret: 'provider-refresh-token',
    });

    expect(encrypted).not.toContain('provider-refresh-token');
    await expect(
      decryptSecret({
        keyMaterial: 'runtime-secret',
        namespace: 'auth-oauth-account-tokens',
        scope: JSON.stringify(['user_1', 'github', 'account_1', 'access_token']),
        encryptedSecret: encrypted,
      }),
    ).rejects.toThrow();
    await expect(
      decryptSecret({
        keyMaterial: 'runtime-secret',
        namespace: 'auth-oauth-account-tokens',
        scope: JSON.stringify(['user_1', 'github', 'account_1', 'refresh_token']),
        encryptedSecret: encrypted,
      }),
    ).resolves.toBe('provider-refresh-token');
  });
  it('isolates namespaces, keys and rejects invalid envelope formats', async () => {
    const input = { keyMaterial: 'key', namespace: 'owner-a', scope: 'scope' };
    const encryptedSecret = await encryptSecret({ ...input, secret: 'token' });
    await expect(
      decryptSecret({ ...input, namespace: 'owner-b', encryptedSecret }),
    ).rejects.toThrow();
    await expect(
      decryptSecret({ ...input, keyMaterial: 'wrong', encryptedSecret }),
    ).rejects.toThrow();
    for (const value of ['v2.a.b', 'v1.a', `${encryptedSecret}.extra`])
      await expect(decryptSecret({ ...input, encryptedSecret: value })).rejects.toThrow();
    expect(await encryptSecret({ ...input, secret: 'token' })).not.toBe(encryptedSecret);
  });
});
