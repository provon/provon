import type { AuthDb } from '../db/scopes.js';
import { and, desc, eq, gte, isNull } from 'drizzle-orm';
import type {
  AuthEmailTokenPurpose,
  AuthEmailTokenRecord,
  AuthEmailTokenRepository,
} from '@provon/auth/email-tokens/repository';

import { authEmailTokens } from '../schema/auth.js';

export function createDrizzleAuthEmailTokenRepository(db: AuthDb): AuthEmailTokenRepository {
  return {
    createToken: (input) => createToken(db, input),
    findRecentToken: (input) => findRecentToken(db, input),
    revokeToken: (input) => revokeToken(db, input),
  };
}

async function createToken(
  db: AuthDb,
  input: {
    id: string;
    userId: string;
    email: string;
    purpose: AuthEmailTokenPurpose;
    tokenHash: string;
    expiresAt: number;
    now: number;
  },
): Promise<void> {
  await db.batch([
    db
      .delete(authEmailTokens)
      .where(
        and(eq(authEmailTokens.userId, input.userId), eq(authEmailTokens.purpose, input.purpose)),
      ),
    db.insert(authEmailTokens).values({
      id: input.id,
      userId: input.userId,
      email: normalizeEmail(input.email) ?? input.email,
      purpose: input.purpose,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      consumedAt: null,
      createdAt: input.now,
      updatedAt: input.now,
    }),
  ]);
}

async function findRecentToken(
  db: AuthDb,
  input: {
    userId: string;
    purpose: AuthEmailTokenPurpose;
    now: number;
    createdAfter: number;
  },
): Promise<AuthEmailTokenRecord | null> {
  const row = await db
    .select({
      userId: authEmailTokens.userId,
      email: authEmailTokens.email,
      expiresAt: authEmailTokens.expiresAt,
      createdAt: authEmailTokens.createdAt,
    })
    .from(authEmailTokens)
    .where(
      and(
        eq(authEmailTokens.userId, input.userId),
        eq(authEmailTokens.purpose, input.purpose),
        isNull(authEmailTokens.consumedAt),
        gte(authEmailTokens.expiresAt, input.now),
        gte(authEmailTokens.createdAt, input.createdAfter),
      ),
    )
    .orderBy(desc(authEmailTokens.createdAt))
    .limit(1)
    .get();
  return row ?? null;
}

async function revokeToken(
  db: AuthDb,
  input: { purpose: AuthEmailTokenPurpose; tokenHash: string },
): Promise<void> {
  await db
    .delete(authEmailTokens)
    .where(
      and(
        eq(authEmailTokens.purpose, input.purpose),
        eq(authEmailTokens.tokenHash, input.tokenHash),
        isNull(authEmailTokens.consumedAt),
      ),
    );
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (!email || !email.includes('@')) return null;
  return email;
}
