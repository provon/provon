import type { Provider } from '@auth/core/providers';
import Credentials from '@auth/core/providers/credentials';
import { CredentialsSignin } from '@auth/core/errors';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import {
  hashPassword,
  verifyPassword,
  type PasswordHashRecord,
} from '@provon/auth/credentials/password';
import { normalizeEmail } from './normalize-email.js';

class EmailNotVerifiedError extends CredentialsSignin {
  override code = 'email_not_verified';
}

/**
 * Hash record verified against when no account matches the presented email.
 * Running a real PBKDF2 derivation on the miss path keeps sign-in response
 * time independent of whether the account exists, denying email enumeration
 * through timing. Generated once and reused; its plaintext is irrelevant.
 */
let dummyPasswordRecordPromise: Promise<PasswordHashRecord> | null = null;
function dummyPasswordRecord(): Promise<PasswordHashRecord> {
  dummyPasswordRecordPromise ??= hashPassword('provon-credentials-miss-dummy-password');
  return dummyPasswordRecordPromise;
}

export function createCredentialProviders(db: SqlExecutor): Provider[] {
  return [
    Credentials({
      id: 'credentials',
      name: 'Email and password',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        const email = normalizeEmail(credentials?.email);
        const password = typeof credentials?.password === 'string' ? credentials.password : '';
        if (!email || !password) return null;

        let res;
        try {
          res = await db.execute({
            sql: `
              SELECT
                u.id,
                u.email,
                u.name,
                u.email_verified,
                u.image,
                c.password_hash,
                c.password_salt,
                c.password_iterations
              FROM users u
              INNER JOIN auth_password_credentials c ON c.user_id = u.id
              WHERE lower(u.email) = lower(?)
              LIMIT 1
            `,
            args: [email],
          });
        } catch (dbError) {
          console.error('[auth][credentials] credential query failed', dbError);
          return null;
        }

        const row = res.rows[0];
        if (!row) {
          await verifyPassword(password, await dummyPasswordRecord());
          return null;
        }

        const ok = await verifyPassword(password, {
          passwordHash: String(row['password_hash']),
          passwordSalt: String(row['password_salt']),
          passwordIterations: Number(row['password_iterations']),
        });
        if (!ok) return null;
        if (row['email_verified'] == null) throw new EmailNotVerifiedError();

        return {
          id: String(row['id']),
          email: String(row['email']),
          name: row['name'] ? String(row['name']) : null,
          image: row['image'] ? String(row['image']) : null,
          emailVerified: row['email_verified'] ? new Date(Number(row['email_verified'])) : null,
        };
      },
    }),
  ];
}
