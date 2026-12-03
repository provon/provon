import type { AuthDb } from '../db/scopes.js';

import { authAccounts, authPasswordCredentials } from '../schema/auth.js';
import { users } from '../schema/tenancy.js';
import { eq, sql } from 'drizzle-orm';
import {
  normalizeAccountName,
  normalizeProfileImageUrl,
  type AccountSettings,
  type AccountSettingsStore,
  type UpdateAccountSettingsInput,
} from '@provon/auth/users/account-settings';

export async function getAccountSettings(
  db: AuthDb,
  userId: string,
): Promise<AccountSettings | null> {
  const [row, accounts, passwordCredential] = await Promise.all([
    db.query.users.findFirst({
      columns: { id: true, email: true, name: true, image: true, emailVerified: true },
      where: eq(users.id, userId),
    }),
    db
      .select({ provider: authAccounts.provider })
      .from(authAccounts)
      .where(eq(authAccounts.userId, userId)),
    db
      .select({ userId: authPasswordCredentials.userId })
      .from(authPasswordCredentials)
      .where(eq(authPasswordCredentials.userId, userId))
      .limit(1),
  ]);
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    image: row.image,
    emailVerified: row.emailVerified,
    hasPassword: passwordCredential.length > 0,
    linkedProviders: [...new Set(accounts.map((account) => account.provider))].sort(),
  };
}

export async function updateAccountSettings(
  db: AuthDb,
  userId: string,
  input: UpdateAccountSettingsInput,
): Promise<AccountSettings> {
  const patch: {
    name?: string | null;
    image?: string | null;
    updatedAt: number;
  } = { updatedAt: Date.now() };
  if (input.name !== undefined) patch.name = normalizeAccountName(input.name);
  if (input.image !== undefined) patch.image = normalizeProfileImageUrl(input.image);
  await db.update(users).set(patch).where(eq(users.id, userId));
  const settings = await getAccountSettings(db, userId);
  if (!settings) throw new Error('User not found');
  return settings;
}

export async function revokeAccountSessions(
  db: AuthDb,
  userId: string,
  validAfter: number,
): Promise<void> {
  await db
    .update(users)
    .set({
      sessionValidAfter: sql`CASE WHEN ${users.sessionValidAfter} > ${validAfter} THEN ${users.sessionValidAfter} ELSE ${validAfter} END`,
      updatedAt: sql`CASE WHEN ${users.updatedAt} > ${validAfter} THEN ${users.updatedAt} ELSE ${validAfter} END`,
    })
    .where(eq(users.id, userId));
}

export interface DrizzleAccountSettingsStoreOptions {
  db: AuthDb;
}

export function createDrizzleAccountSettingsStore({
  db,
}: DrizzleAccountSettingsStoreOptions): AccountSettingsStore {
  return {
    getSettings: (userId) => getAccountSettings(db, userId),
    updateSettings: (userId, input) => updateAccountSettings(db, userId, input),
    revokeSessions: (userId, validAfter) => revokeAccountSessions(db, userId, validAfter),
  };
}
