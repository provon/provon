import type { EmailVerificationCommand } from '@provon/auth/email-tokens/email-verification-command';
import { InvalidOrExpiredTokenError } from '@provon/auth/email-tokens/errors';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';

export interface DrizzleEmailVerificationCommandOptions {
  db: SqlExecutor;
}

export function createDrizzleEmailVerificationCommand({
  db,
}: DrizzleEmailVerificationCommandOptions): EmailVerificationCommand {
  return {
    execute: (input) => verifyEmail(db, input),
  };
}

async function verifyEmail(
  db: SqlExecutor,
  input: { tokenHash: string; now: number },
): Promise<{ userId: string; email: string }> {
  const results = await db.batch(
    [
      {
        sql: `
          UPDATE users
          SET email_verified = COALESCE(email_verified, ?), updated_at = ?
          WHERE id = (
            SELECT user_id
            FROM auth_email_tokens
            WHERE purpose = 'email_verification'
              AND token_hash = ?
              AND consumed_at IS NULL
              AND expires_at >= ?
          )
        `,
        args: [input.now, input.now, input.tokenHash, input.now],
      },
      consumeTokenStatement('email_verification', input),
    ],
    'write',
  );
  return consumedTokenResult(results[1]);
}

function consumeTokenStatement(
  purpose: 'email_verification' | 'password_reset',
  input: { tokenHash: string; now: number },
): { sql: string; args: unknown[] } {
  return {
    sql: `
      UPDATE auth_email_tokens
      SET consumed_at = ?, updated_at = ?
      WHERE purpose = ?
        AND token_hash = ?
        AND consumed_at IS NULL
        AND expires_at >= ?
      RETURNING user_id, email
    `,
    args: [input.now, input.now, purpose, input.tokenHash, input.now],
  };
}

function consumedTokenResult(result: { rows: Array<Record<string, unknown>> } | undefined): {
  userId: string;
  email: string;
} {
  const row = result?.rows[0];
  if (!row) throw new InvalidOrExpiredTokenError();
  return {
    userId: String(row['user_id']),
    email: String(row['email']),
  };
}
