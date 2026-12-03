import { createClient, type Client } from '@libsql/client';
import { UserAlreadyExistsError } from '@provon/auth/users/user-store';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import { createDrizzleUserStore } from './user-store.js';

const password = {
  passwordHash: 'hash',
  passwordSalt: 'salt',
  passwordIterations: 100_000,
};

describe('createDrizzleUserStore', () => {
  it('maps case-insensitive email uniqueness conflicts to UserAlreadyExistsError', async () => {
    const client = await createTestClient();
    try {
      const store = createDrizzleUserStore({ db: createMetaDb(client) });
      await store.createPasswordUser({ id: 'user_1', email: 'User@example.com', ...password });

      await expect(
        store.createPasswordUser({ id: 'user_2', email: 'user@EXAMPLE.com', ...password }),
      ).rejects.toBeInstanceOf(UserAlreadyExistsError);

      await expect(rowCount(client, 'users')).resolves.toBe(1);
      await expect(rowCount(client, 'auth_password_credentials')).resolves.toBe(1);
    } finally {
      client.close();
    }
  });

  it('rolls back the user row when credential creation fails', async () => {
    const client = await createTestClient();
    try {
      await client.executeMultiple(`
        CREATE TRIGGER reject_password_credentials
        BEFORE INSERT ON auth_password_credentials
        BEGIN
          SELECT RAISE(ABORT, 'password credentials rejected');
        END;
      `);
      const store = createDrizzleUserStore({ db: createMetaDb(client) });

      await expect(
        store.createPasswordUser({ id: 'user_3', email: 'user@example.com', ...password }),
      ).rejects.toThrow('password credentials rejected');

      await expect(rowCount(client, 'users')).resolves.toBe(0);
      await expect(rowCount(client, 'auth_password_credentials')).resolves.toBe(0);
    } finally {
      client.close();
    }
  });
});

async function createTestClient(): Promise<Client> {
  const client = createClient({ url: 'file::memory:' });
  await client.executeMultiple(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY NOT NULL,
      email TEXT NOT NULL,
      name TEXT,
      email_verified INTEGER,
      session_valid_after INTEGER DEFAULT 0 NOT NULL,
      image TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX idx_users_email_lower_unique ON users (lower(email));
    CREATE TABLE auth_password_credentials (
      user_id TEXT PRIMARY KEY NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      password_iterations INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE cascade ON DELETE cascade
    );
  `);
  return client;
}

async function rowCount(client: Client, table: string): Promise<number> {
  const result = await client.execute(`SELECT count(*) AS count FROM ${table}`);
  return Number(result.rows[0]?.['count']);
}
