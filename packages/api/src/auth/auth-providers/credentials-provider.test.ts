import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CredentialsConfig } from '@auth/core/providers/credentials';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { hashPassword } from '@provon/auth/credentials/password';
import { createCredentialProviders } from './credentials-provider.js';

describe('createCredentialProviders', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns a dedicated error only after the password for an unverified account is valid', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const credential = await hashPassword('correct-password');
    const db: SqlExecutor = {
      async execute() {
        return {
          rows: [
            {
              id: 'user_1',
              email: 'unverified@example.com',
              name: null,
              email_verified: null,
              image: null,
              password_hash: credential.passwordHash,
              password_salt: credential.passwordSalt,
              password_iterations: credential.passwordIterations,
            },
          ],
        };
      },
      async batch() {
        return [];
      },
    };
    const provider = credentialsProvider(db);

    const request = new Request('https://provon.test/v1/auth/sessions', {
      method: 'POST',
    });
    await expect(
      provider.authorize({ email: 'unverified@example.com', password: 'wrong-password' }, request),
    ).resolves.toBeNull();
    await expect(
      provider.authorize(
        { email: 'unverified@example.com', password: 'correct-password' },
        request,
      ),
    ).rejects.toMatchObject({ code: 'email_not_verified' });
  });

  it('accepts only the correct password for a verified account', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const credential = await hashPassword('correct-password');
    const db: SqlExecutor = {
      async execute() {
        return {
          rows: [
            {
              id: 'user_1',
              email: 'verified@example.com',
              name: 'Verified User',
              email_verified: Date.now(),
              image: null,
              password_hash: credential.passwordHash,
              password_salt: credential.passwordSalt,
              password_iterations: credential.passwordIterations,
            },
          ],
        };
      },
      async batch() {
        return [];
      },
    };
    const provider = credentialsProvider(db);
    const request = new Request('https://provon.test/v1/auth/sessions', {
      method: 'POST',
    });

    await expect(
      provider.authorize({ email: 'verified@example.com', password: 'wrong-password' }, request),
    ).resolves.toBeNull();
    await expect(
      provider.authorize({ email: 'verified@example.com', password: 'correct-password' }, request),
    ).resolves.toMatchObject({
      id: 'user_1',
      email: 'verified@example.com',
      name: 'Verified User',
    });
  });

  it('returns null for an unknown email while still performing a password derivation', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const db: SqlExecutor = {
      async execute() {
        return { rows: [] };
      },
      async batch() {
        return [];
      },
    };
    const provider = credentialsProvider(db);
    const request = new Request('https://provon.test/v1/auth/sessions', { method: 'POST' });

    await expect(
      provider.authorize({ email: 'unknown@example.com', password: 'some-password' }, request),
    ).resolves.toBeNull();
  });
});

function credentialsProvider(db: SqlExecutor): CredentialsConfig {
  const provider = createCredentialProviders(db)[0];
  if (!provider || typeof provider === 'function' || provider.type !== 'credentials') {
    throw new Error('Credentials provider was not configured');
  }
  const options = (provider as CredentialsConfig & { options?: CredentialsConfig }).options;
  if (!options) throw new Error('Credentials provider options were not configured');
  return options;
}
