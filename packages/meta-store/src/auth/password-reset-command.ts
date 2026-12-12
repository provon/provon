import type {
  PasswordResetCommand,
  PasswordResetEffects,
} from '@provon/auth/email-tokens/password-reset-command';
import { InvalidOrExpiredTokenError } from '@provon/auth/email-tokens/errors';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';

export interface DrizzlePasswordResetCommandOptions {
  db: SqlExecutor;
}

export function createDrizzlePasswordResetCommand({
  db,
}: DrizzlePasswordResetCommandOptions): PasswordResetCommand {
  return {
    execute: (input) => resetPassword(db, input),
  };
}

async function resetPassword(
  db: SqlExecutor,
  input: {
    tokenHash: string;
    passwordHash: string;
    passwordSalt: string;
    passwordIterations: number;
    now: number;
    effects: PasswordResetEffects;
  },
): Promise<{ userId: string; email: string }> {
  const activeTokenSql = `
    SELECT user_id
    FROM auth_email_tokens
    WHERE purpose = 'password_reset'
      AND token_hash = ?
      AND consumed_at IS NULL
      AND expires_at >= ?
  `;
  const results = await db.batch(
    [
      {
        sql: `
          INSERT INTO auth_password_credentials (
            user_id, password_hash, password_salt, password_iterations, created_at, updated_at
          )
          SELECT user_id, ?, ?, ?, ?, ?
          FROM auth_email_tokens
          WHERE purpose = 'password_reset'
            AND token_hash = ?
            AND consumed_at IS NULL
            AND expires_at >= ?
          ON CONFLICT(user_id) DO UPDATE SET
            password_hash = excluded.password_hash,
            password_salt = excluded.password_salt,
            password_iterations = excluded.password_iterations,
            updated_at = excluded.updated_at
        `,
        args: [
          input.passwordHash,
          input.passwordSalt,
          input.passwordIterations,
          input.now,
          input.now,
          input.tokenHash,
          input.now,
        ],
      },
      applyAccountEffectsStatement(activeTokenSql, input),
      consumeTokenStatement('password_reset', input),
    ],
    'write',
  );
  return consumedTokenResult(results[2]);
}

/**
 * Applies the domain-supplied account effects. The adapter chooses only *how*
 * to express them in SQL — never *whether* they happen. `session_valid_after`
 * is clamped so an existing, later threshold is never moved backwards.
 */
function applyAccountEffectsStatement(
  activeTokenSql: string,
  input: { tokenHash: string; now: number; effects: PasswordResetEffects },
): { sql: string; args: unknown[] } {
  const assignments: string[] = [];
  const args: unknown[] = [];

  if (input.effects.markEmailVerified) {
    assignments.push('email_verified = COALESCE(email_verified, ?)');
    args.push(input.now);
  }

  const invalidateBefore = input.effects.invalidateAccessIssuedBefore;
  if (invalidateBefore !== null) {
    assignments.push(`session_valid_after = CASE
                WHEN COALESCE(session_valid_after, 0) > ? THEN session_valid_after
                ELSE ?
              END`);
    args.push(invalidateBefore, invalidateBefore);
  }

  assignments.push('updated_at = ?');
  args.push(input.now);

  return {
    sql: `
      UPDATE users
      SET ${assignments.join(',\n              ')}
      WHERE id = (${activeTokenSql})
    `,
    args: [...args, input.tokenHash, input.now],
  };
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
