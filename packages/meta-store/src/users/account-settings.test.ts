import { createClient } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import { createDrizzleAccountSettingsStore } from './account-settings.js';

describe('createDrizzleAccountSettingsStore', () => {
  it('returns linked identity providers as account settings state', async () => {
    const client = createClient({ url: 'file::memory:' });
    try {
      await client.batch(
        [
          `CREATE TABLE users (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            name TEXT,
            email_verified INTEGER,
            session_valid_after INTEGER NOT NULL DEFAULT 0,
            image TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          )`,
          `CREATE TABLE auth_accounts (
            user_id TEXT NOT NULL,
            type TEXT NOT NULL,
            provider TEXT NOT NULL,
            provider_account_id TEXT NOT NULL,
            PRIMARY KEY (provider, provider_account_id)
          )`,
          `CREATE TABLE auth_password_credentials (
            user_id TEXT PRIMARY KEY,
            password_hash TEXT NOT NULL,
            password_salt TEXT NOT NULL,
            password_iterations INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          )`,
          `INSERT INTO users (
            id, email, name, email_verified, image, created_at, updated_at
          ) VALUES (
            'user_1', 'user@example.com', 'User', 1700000000000,
            'https://example.com/avatar.png', 1, 1
          )`,
          `INSERT INTO auth_accounts (
            user_id, type, provider, provider_account_id
          ) VALUES
            ('user_1', 'oidc', 'google', 'google_1'),
            ('user_1', 'oauth', 'github', 'github_1')`,
          `INSERT INTO auth_password_credentials (
            user_id, password_hash, password_salt, password_iterations, created_at, updated_at
          ) VALUES (
            'user_1', 'hash', 'salt', 100000, 1, 1
          )`,
        ],
        'write',
      );

      const store = createDrizzleAccountSettingsStore({ db: createMetaDb(client) });

      await expect(store.getSettings('user_1')).resolves.toEqual({
        id: 'user_1',
        email: 'user@example.com',
        name: 'User',
        image: 'https://example.com/avatar.png',
        emailVerified: 1_700_000_000_000,
        hasPassword: true,
        linkedProviders: ['github', 'google'],
      });

      await expect(store.updateSettings('user_1', { name: 'Ada' })).resolves.toMatchObject({
        name: 'Ada',
        image: 'https://example.com/avatar.png',
      });

      await store.revokeSessions('user_1', 2_000);
      await store.revokeSessions('user_1', 1_000);
      const result = await client.execute({
        sql: 'SELECT session_valid_after FROM users WHERE id = ?',
        args: ['user_1'],
      });
      expect(Number(result.rows[0]?.['session_valid_after'])).toBe(2_000);
    } finally {
      client.close();
    }
  });
});
