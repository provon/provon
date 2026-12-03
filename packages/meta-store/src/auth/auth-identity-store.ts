import type { AuthDb } from '../db/scopes.js';
import { and, eq, sql } from 'drizzle-orm';
import type {
  AuthFederatedAccountRecord,
  AuthFederatedAccountRef,
  AuthIdentityStore,
  AuthIdentityUserPatch,
  AuthIdentityUserRecord,
} from '@provon/auth/identity/store';

import { authAccounts } from '../schema/auth.js';
import { users } from '../schema/tenancy.js';

export interface DrizzleAuthIdentityStoreOptions {
  db: AuthDb;
}

const userColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  emailVerified: users.emailVerified,
  image: users.image,
} as const;

export function createDrizzleAuthIdentityStore({
  db,
}: DrizzleAuthIdentityStoreOptions): AuthIdentityStore {
  return {
    async createUser(user, now = Date.now()) {
      await db.insert(users).values({
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerified,
        image: user.image,
        createdAt: now,
        updatedAt: now,
      });
    },

    async findUserById(id) {
      return selectUser(db, eq(users.id, id));
    },

    async findUserByEmail(email) {
      return selectUser(db, sql`lower(${users.email}) = lower(${email})`);
    },

    async findUserByFederatedAccount(ref) {
      const row = await db
        .select(userColumns)
        .from(users)
        .innerJoin(
          authAccounts,
          and(
            eq(authAccounts.userId, users.id),
            eq(authAccounts.provider, ref.provider),
            eq(authAccounts.providerAccountId, ref.providerAccountId),
          ),
        )
        .limit(1)
        .then((rows) => rows[0]);
      return row ?? null;
    },

    async updateUser(id, patch: AuthIdentityUserPatch, now = Date.now()) {
      await db
        .update(users)
        .set({
          email: patch.email,
          name: patch.name,
          emailVerified: patch.emailVerified,
          image: patch.image,
          updatedAt: now,
        })
        .where(eq(users.id, id));
    },

    async deleteUser(id) {
      await db.delete(users).where(eq(users.id, id));
    },

    async markEmailVerifiedIfUnset({ userId, verifiedAt, now = Date.now() }) {
      await db
        .update(users)
        .set({
          emailVerified: sql<number>`coalesce(${users.emailVerified}, ${verifiedAt})`,
          updatedAt: now,
        })
        .where(eq(users.id, userId));
    },

    async linkFederatedAccount(account, now = Date.now()) {
      const values = federatedAccountValues(account);
      await db
        .insert(authAccounts)
        .values({ ...values, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: [authAccounts.provider, authAccounts.providerAccountId],
          set: { ...values, updatedAt: now },
        });
    },

    async unlinkFederatedAccount(ref) {
      await db.delete(authAccounts).where(federatedAccountFilter(ref));
    },

    async findFederatedAccount(ref) {
      const row = await db.query.authAccounts.findFirst({
        where: federatedAccountFilter(ref),
      });
      return row ? federatedAccountFromRow(row) : null;
    },
  };
}

type UserWhere = NonNullable<Parameters<AuthDb['query']['users']['findFirst']>[0]>['where'];

async function selectUser(db: AuthDb, where: UserWhere): Promise<AuthIdentityUserRecord | null> {
  const row = await db.query.users.findFirst({
    columns: { id: true, email: true, name: true, emailVerified: true, image: true },
    where,
  });
  return row ?? null;
}

function federatedAccountFilter(ref: AuthFederatedAccountRef) {
  return and(
    eq(authAccounts.provider, ref.provider),
    eq(authAccounts.providerAccountId, ref.providerAccountId),
  );
}

function federatedAccountValues(account: AuthFederatedAccountRecord) {
  return {
    userId: account.userId,
    type: account.type,
    provider: account.provider,
    providerAccountId: account.providerAccountId,
    encryptedRefreshToken: account.encryptedRefreshToken,
    encryptedAccessToken: account.encryptedAccessToken,
    expiresAt: account.expiresAt,
    tokenType: account.tokenType,
    scope: account.scope,
    encryptedIdToken: account.encryptedIdToken,
    sessionState: account.sessionState,
    encryptedOauthTokenSecret: account.encryptedOauthTokenSecret,
    encryptedOauthToken: account.encryptedOauthToken,
  };
}

function federatedAccountFromRow(
  row: typeof authAccounts.$inferSelect,
): AuthFederatedAccountRecord {
  return {
    userId: row.userId,
    type: row.type,
    provider: row.provider,
    providerAccountId: row.providerAccountId,
    encryptedRefreshToken: row.encryptedRefreshToken,
    encryptedAccessToken: row.encryptedAccessToken,
    expiresAt: row.expiresAt,
    tokenType: row.tokenType,
    scope: row.scope,
    encryptedIdToken: row.encryptedIdToken,
    sessionState: row.sessionState,
    encryptedOauthTokenSecret: row.encryptedOauthTokenSecret,
    encryptedOauthToken: row.encryptedOauthToken,
  };
}
