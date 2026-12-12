import { createClient, type Client } from '@libsql/client';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { InvalidOrExpiredTokenError } from '@provon/auth/email-tokens/errors';
import { createDrizzlePasswordResetCommand } from './password-reset-command.js';

/**
 * The account-state consequences of a reset are decided by `@provon/auth` and
 * passed in as `effects`. These tests pin that the adapter applies exactly what
 * it is told — including never moving an existing `session_valid_after`
 * backwards — so the policy cannot silently drift back into SQL.
 */
describe('createDrizzlePasswordResetCommand', () => {
  const RESET_AT = 5_000;

  it('applies the effects the domain asks for and consumes the token', async () => {
    const client = await createSeededDb({ sessionValidAfter: 0, emailVerified: null });
    const command = createDrizzlePasswordResetCommand({ db: client });

    const result = await command.execute({
      tokenHash: 'reset_hash',
      passwordHash: 'hash',
      passwordSalt: 'salt',
      passwordIterations: 10,
      now: RESET_AT,
      effects: { markEmailVerified: true, invalidateAccessIssuedBefore: RESET_AT },
    });

    expect(result).toEqual({ userId: 'user_1', email: 'user@example.com' });
    const user = await readUser(client);
    expect(user.email_verified).toBe(RESET_AT);
    expect(user.session_valid_after).toBe(RESET_AT);
    expect(await credentialCount(client)).toBe(1);
    expect(await consumedAt(client)).toBe(RESET_AT);
  });

  it('never moves an existing later session threshold backwards', async () => {
    const later = RESET_AT + 1_000;
    const client = await createSeededDb({ sessionValidAfter: later, emailVerified: null });
    const command = createDrizzlePasswordResetCommand({ db: client });

    await command.execute({
      tokenHash: 'reset_hash',
      passwordHash: 'hash',
      passwordSalt: 'salt',
      passwordIterations: 10,
      now: RESET_AT,
      effects: { markEmailVerified: true, invalidateAccessIssuedBefore: RESET_AT },
    });

    expect((await readUser(client)).session_valid_after).toBe(later);
  });

  it('leaves account state alone when the domain requests no effects', async () => {
    const client = await createSeededDb({ sessionValidAfter: 0, emailVerified: null });
    const command = createDrizzlePasswordResetCommand({ db: client });

    await command.execute({
      tokenHash: 'reset_hash',
      passwordHash: 'hash',
      passwordSalt: 'salt',
      passwordIterations: 10,
      now: RESET_AT,
      effects: { markEmailVerified: false, invalidateAccessIssuedBefore: null },
    });

    const user = await readUser(client);
    expect(user.email_verified).toBeNull();
    expect(user.session_valid_after).toBe(0);
    // The credential still rotates; only the account-state effects are skipped.
    expect(await credentialCount(client)).toBe(1);
  });

  it('preserves an already-verified email instead of overwriting it', async () => {
    const client = await createSeededDb({ sessionValidAfter: 0, emailVerified: 42 });
    const command = createDrizzlePasswordResetCommand({ db: client });

    await command.execute({
      tokenHash: 'reset_hash',
      passwordHash: 'hash',
      passwordSalt: 'salt',
      passwordIterations: 10,
      now: RESET_AT,
      effects: { markEmailVerified: true, invalidateAccessIssuedBefore: RESET_AT },
    });

    expect((await readUser(client)).email_verified).toBe(42);
  });

  it('rejects an expired token without touching the account', async () => {
    const client = await createSeededDb({
      sessionValidAfter: 0,
      emailVerified: null,
      expiresAt: RESET_AT - 1,
    });
    const command = createDrizzlePasswordResetCommand({ db: client });

    const rejection = command.execute({
      tokenHash: 'reset_hash',
      passwordHash: 'hash',
      passwordSalt: 'salt',
      passwordIterations: 10,
      now: RESET_AT,
      effects: { markEmailVerified: true, invalidateAccessIssuedBefore: RESET_AT },
    });
    await expect(rejection).rejects.toBeInstanceOf(InvalidOrExpiredTokenError);
    await expect(rejection).rejects.toThrow('Invalid or expired token');

    const user = await readUser(client);
    expect(user.email_verified).toBeNull();
    expect(user.session_valid_after).toBe(0);
    expect(await credentialCount(client)).toBe(0);
  });
});

async function createSeededDb(input: {
  sessionValidAfter: number;
  emailVerified: number | null;
  expiresAt?: number;
}): Promise<Client> {
  const client = createClient({
    url: `file:${join(tmpdir(), `provon-password-reset-${randomUUID()}.db`)}`,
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
    `CREATE TABLE auth_password_credentials (
      user_id TEXT PRIMARY KEY REFERENCES users(id),
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      password_iterations INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  ]);
  await client.batch(
    [
      {
        sql: `INSERT INTO users (id, email, name, email_verified, session_valid_after, created_at, updated_at)
              VALUES ('user_1', 'user@example.com', NULL, ?, ?, 1, 1)`,
        args: [input.emailVerified, input.sessionValidAfter],
      },
      {
        sql: `INSERT INTO auth_email_tokens (
                id, user_id, email, purpose, token_hash, expires_at, consumed_at, created_at, updated_at
              ) VALUES ('tok_1', 'user_1', 'user@example.com', 'password_reset', 'reset_hash', ?, NULL, 1, 1)`,
        args: [input.expiresAt ?? 1_000_000],
      },
    ],
    'write',
  );
  return client;
}

async function readUser(
  client: Client,
): Promise<{ email_verified: number | null; session_valid_after: number }> {
  const result = await client.execute({
    sql: 'SELECT email_verified, session_valid_after FROM users WHERE id = ?',
    args: ['user_1'],
  });
  const row = result.rows[0];
  const verified = row?.['email_verified'];
  return {
    email_verified: verified === null || verified === undefined ? null : Number(verified),
    session_valid_after: Number(row?.['session_valid_after']),
  };
}

async function credentialCount(client: Client): Promise<number> {
  const result = await client.execute('SELECT COUNT(*) AS count FROM auth_password_credentials');
  return Number(result.rows[0]?.['count']);
}

async function consumedAt(client: Client): Promise<number> {
  const result = await client.execute({
    sql: 'SELECT consumed_at FROM auth_email_tokens WHERE id = ?',
    args: ['tok_1'],
  });
  return Number(result.rows[0]?.['consumed_at']);
}
