import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createMetaDb } from '../db/meta-db.js';
import { authEmailTokens } from '../schema/auth.js';
import { createDrizzleAuthEmailTokenRepository } from './auth-email-token-repository.js';

describe('DrizzleAuthEmailTokenRepository', () => {
  it('finds only recent active email tokens', async () => {
    const { db } = await createSeededDb();
    const repository = createDrizzleAuthEmailTokenRepository(db);

    await createToken(repository, {
      purpose: 'password_reset',
      tokenHash: 'token_hash_recent',
      expiresAt: 2_000,
      now: 1_000,
    });

    await expect(
      repository.findRecentToken({
        userId: 'user_1',
        purpose: 'password_reset',
        now: 1_500,
        createdAfter: 900,
      }),
    ).resolves.toEqual({
      userId: 'user_1',
      email: 'user@example.com',
      expiresAt: 2_000,
      createdAt: 1_000,
    });

    await expect(
      repository.findRecentToken({
        userId: 'user_1',
        purpose: 'password_reset',
        now: 1_500,
        createdAfter: 1_001,
      }),
    ).resolves.toBeNull();

    await expect(
      repository.findRecentToken({
        userId: 'user_1',
        purpose: 'password_reset',
        now: 2_001,
        createdAfter: 900,
      }),
    ).resolves.toBeNull();

    await repository.revokeToken({
      purpose: 'password_reset',
      tokenHash: 'token_hash_recent',
    });

    await expect(
      repository.findRecentToken({
        userId: 'user_1',
        purpose: 'password_reset',
        now: 1_500,
        createdAfter: 900,
      }),
    ).resolves.toBeNull();
  });

  it('revokes only the failed-delivery token and leaves a newer token active', async () => {
    const { db } = await createSeededDb();
    const repository = createDrizzleAuthEmailTokenRepository(db);
    await createToken(repository, {
      purpose: 'password_reset',
      tokenHash: 'failed_delivery_hash',
      expiresAt: 2_000,
      now: 1_000,
    });
    await createToken(repository, {
      purpose: 'password_reset',
      tokenHash: 'newer_hash',
      expiresAt: 3_000,
      now: 1_100,
    });

    await repository.revokeToken({
      purpose: 'password_reset',
      tokenHash: 'failed_delivery_hash',
    });

    await expect(tokenExists(db, 'failed_delivery_hash')).resolves.toBe(false);
    await expect(tokenExists(db, 'newer_hash')).resolves.toBe(true);
  });
});

type EmailTokenRepository = ReturnType<typeof createDrizzleAuthEmailTokenRepository>;

async function createSeededDb(): Promise<{ client: Client; db: ReturnType<typeof createMetaDb> }> {
  const client = createClient({
    url: `file:${join(tmpdir(), `provon-email-token-store-${randomUUID()}.db`)}`,
  });
  await client.batch([
    `CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT,
      email_verified INTEGER,
      session_valid_after INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE auth_email_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      email TEXT NOT NULL,
      purpose TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `INSERT INTO users (id, email, name, email_verified, created_at, updated_at)
     VALUES ('user_1', 'user@example.com', NULL, NULL, 1, 1)`,
  ]);
  const db = createMetaDb(client);
  return { client, db };
}

let recordIdSeed = 0;

async function createToken(
  repository: EmailTokenRepository,
  input: {
    purpose: 'email_verification' | 'password_reset';
    tokenHash: string;
    expiresAt: number;
    now: number;
  },
): Promise<void> {
  recordIdSeed += 1;
  await repository.createToken({
    id: `emailtok_test_${recordIdSeed}`,
    userId: 'user_1',
    email: 'User@Example.com',
    ...input,
  });
}

async function tokenExists(
  db: ReturnType<typeof createMetaDb>,
  tokenHash: string,
): Promise<boolean> {
  const row = await db
    .select({ userId: authEmailTokens.userId })
    .from(authEmailTokens)
    .where(eq(authEmailTokens.tokenHash, tokenHash))
    .limit(1)
    .get();
  return row !== undefined;
}
