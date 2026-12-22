import { createClient } from '@libsql/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createUserDelegatedAccessStore } from './user-delegated-access-store.js';

const clients: ReturnType<typeof createClient>[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe('user delegated access store', () => {
  it('consumes codes once, rotates refresh tokens, and revokes on replay', async () => {
    const client = createClient({ url: ':memory:' });
    clients.push(client);
    await createSchema(client);
    const store = createUserDelegatedAccessStore({ db: client as never });

    await store.createAuthorizationCode({
      id: 'code_1',
      codeHash: 'code_hash',
      userId: 'user_1',
      clientId: 'provon-cli',
      redirectUri: 'http://127.0.0.1:4123/callback',
      codeChallenge: 'challenge',
      defaultProjectId: 'project_1',
      expiresAt: 2_000,
      now: 1_000,
    });
    const exchangeInput = {
      id: 'grant_1',
      codeHash: 'code_hash',
      clientId: 'provon-cli',
      redirectUri: 'http://127.0.0.1:4123/callback',
      codeChallenge: 'challenge',
      accessTokenHash: 'access_1',
      accessTokenIssuedAt: 1_000,
      accessTokenExpiresAt: 2_000,
      refreshTokenHash: 'refresh_1',
      refreshTokenExpiresAt: 10_000,
      now: 1_000,
    };

    await expect(
      store.exchangeAuthorizationCode({
        ...exchangeInput,
        id: 'grant_wrong_client',
        clientId: 'other-client',
      }),
    ).resolves.toBeNull();
    await expect(store.exchangeAuthorizationCode(exchangeInput)).resolves.toEqual({
      userId: 'user_1',
      defaultProjectId: 'project_1',
    });
    await expect(
      store.exchangeAuthorizationCode({ ...exchangeInput, id: 'grant_2' }),
    ).resolves.toBeNull();
    await expect(
      store.resolveAccessToken({ accessTokenHash: 'access_1', now: 1_500 }),
    ).resolves.toMatchObject({ grantId: 'grant_1', userId: 'user_1' });

    await expect(
      store.rotateRefreshToken({
        refreshTokenHash: 'refresh_1',
        clientId: 'provon-cli',
        accessTokenHash: 'access_2',
        accessTokenIssuedAt: 1_600,
        accessTokenExpiresAt: 2_600,
        nextRefreshTokenHash: 'refresh_2',
        now: 1_600,
      }),
    ).resolves.toEqual({
      status: 'rotated',
      userId: 'user_1',
      refreshTokenExpiresAt: 10_000,
    });
    await expect(
      store.resolveAccessToken({ accessTokenHash: 'access_1', now: 1_700 }),
    ).resolves.toBeNull();
    await expect(
      store.resolveAccessToken({ accessTokenHash: 'access_2', now: 1_700 }),
    ).resolves.toMatchObject({ grantId: 'grant_1' });

    await expect(
      store.rotateRefreshToken({
        refreshTokenHash: 'refresh_1',
        clientId: 'provon-cli',
        accessTokenHash: 'access_3',
        accessTokenIssuedAt: 1_800,
        accessTokenExpiresAt: 2_800,
        nextRefreshTokenHash: 'refresh_3',
        now: 1_800,
      }),
    ).resolves.toEqual({ status: 'reused' });
    await expect(
      store.resolveAccessToken({ accessTokenHash: 'access_2', now: 1_900 }),
    ).resolves.toBeNull();
  });

  it('consumes desktop authorization codes once without a default project', async () => {
    const client = createClient({ url: ':memory:' });
    clients.push(client);
    await createSchema(client);
    const store = createUserDelegatedAccessStore({ db: client as never });

    await store.createAuthorizationCode({
      id: 'desktop_code_1',
      codeHash: 'desktop_hash',
      userId: 'user_1',
      clientId: 'provon-desktop',
      redirectUri: 'http://127.0.0.1:4123/callback',
      codeChallenge: 'desktop_challenge',
      defaultProjectId: null,
      expiresAt: 2_000,
      now: 1_000,
    });
    const consumeInput = {
      codeHash: 'desktop_hash',
      clientId: 'provon-desktop',
      redirectUri: 'http://127.0.0.1:4123/callback',
      codeChallenge: 'desktop_challenge',
      now: 1_500,
    };

    await expect(
      store.consumeAuthorizationCode({ ...consumeInput, codeChallenge: 'wrong_challenge' }),
    ).resolves.toBeNull();
    await expect(
      store.consumeAuthorizationCode({ ...consumeInput, now: 2_001 }),
    ).resolves.toBeNull();
    await expect(store.consumeAuthorizationCode(consumeInput)).resolves.toEqual({
      userId: 'user_1',
      defaultProjectId: null,
    });
    await expect(store.consumeAuthorizationCode(consumeInput)).resolves.toBeNull();
  });
});

async function createSchema(client: ReturnType<typeof createClient>): Promise<void> {
  await client.executeMultiple(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      name TEXT,
      image TEXT,
      session_valid_after INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE user_authorization_codes (
      id TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      default_project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE user_access_grants (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      access_token_hash TEXT NOT NULL UNIQUE,
      access_token_issued_at INTEGER NOT NULL,
      access_token_expires_at INTEGER NOT NULL,
      refresh_token_hash TEXT NOT NULL UNIQUE,
      previous_refresh_token_hash TEXT UNIQUE,
      refresh_token_expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_used_at INTEGER,
      revoked_at INTEGER
    );
    INSERT INTO users (id, email, name, image, session_valid_after)
    VALUES ('user_1', 'user@example.com', 'User', NULL, 0);
    INSERT INTO projects (id) VALUES ('project_1');
  `);
}
