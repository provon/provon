import type { AuthDb } from '../db/scopes.js';
import { sql } from 'drizzle-orm';
import {
  UserAlreadyExistsError,
  type CreatePasswordUserInput,
  type UserRecord,
  type UserStore,
} from '@provon/auth/users/user-store';

import { authPasswordCredentials } from '../schema/auth.js';
import { users } from '../schema/tenancy.js';

export interface DrizzleUserStoreOptions {
  db: AuthDb;
}

export function createDrizzleUserStore({ db }: DrizzleUserStoreOptions): UserStore {
  return {
    async findByEmail(email: string): Promise<UserRecord | null> {
      const row = await db
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          emailVerified: users.emailVerified,
        })
        .from(users)
        .where(sql`lower(${users.email}) = lower(${email})`)
        .limit(1)
        .get();
      if (!row) return null;
      return {
        id: row.id,
        email: row.email,
        name: row.name ?? null,
        emailVerified: row.emailVerified ?? null,
      };
    },

    async createPasswordUser(input: CreatePasswordUserInput): Promise<UserRecord> {
      const now = Date.now();

      try {
        await db.batch([
          db.insert(users).values({
            id: input.id,
            email: input.email,
            name: input.name ?? null,
            emailVerified: null,
            image: null,
            createdAt: now,
            updatedAt: now,
          }),
          db.insert(authPasswordCredentials).values({
            userId: input.id,
            passwordHash: input.passwordHash,
            passwordSalt: input.passwordSalt,
            passwordIterations: input.passwordIterations,
            createdAt: now,
            updatedAt: now,
          }),
        ]);
      } catch (error) {
        if (isUniqueConstraintError(error)) throw new UserAlreadyExistsError();
        throw error;
      }

      return {
        id: input.id,
        email: input.email,
        name: input.name ?? null,
        emailVerified: null,
      };
    },
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  return /unique constraint/i.test(message) || /SQLITE_CONSTRAINT_UNIQUE/i.test(code);
}
