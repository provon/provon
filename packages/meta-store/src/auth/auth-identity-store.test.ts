import { createClient, type Client } from '@libsql/client';
import { rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';

import { createMetaDb } from '../db/meta-db.js';
import { createDrizzleAuthIdentityStore } from './auth-identity-store.js';

const clients: Array<{ client: Client; path: string }> = [];

async function createStore() {
  const path = join(tmpdir(), `provon-auth-identity-${randomUUID()}.db`);
  const client = createClient({ url: `file:${path}` });
  clients.push({ client, path });
  await client.executeMultiple(`
    PRAGMA foreign_keys = ON;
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
  `);
  return { client, store: createDrizzleAuthIdentityStore({ db: createMetaDb(client) }) };
}

afterEach(async () => {
  await Promise.all(
    clients.splice(0).map(async ({ client, path }) => {
      client.close();
      await rm(path, { force: true });
    }),
  );
});

describe('createDrizzleAuthIdentityStore', () => {
  it('deletes a user row on demand', async () => {
    const { client, store } = await createStore();
    await store.createUser({
      id: 'user_1',
      email: 'user@example.com',
      name: 'User',
      emailVerified: null,
      image: null,
    });

    await store.deleteUser('user_1');

    expect((await client.execute('SELECT id FROM users')).rows).toHaveLength(0);
  });
});
