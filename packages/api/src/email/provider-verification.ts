import type { AuthIdentityStore } from '@provon/auth/identity/store';

interface ProviderEmailVerificationProfile {
  email?: unknown;
  emailVerified?: unknown;
}

export function providerEmailVerifiedTimestamp(input: {
  userEmail: string | null | undefined;
  profile: unknown;
}): number | null {
  const profile = input.profile as ProviderEmailVerificationProfile | null;
  if (!profile) return null;

  const profileEmail = normalizeEmail(profile.email);
  const userEmail = normalizeEmail(input.userEmail);
  if (!profileEmail || !userEmail || profileEmail !== userEmail) return null;

  if (!(profile.emailVerified instanceof Date)) return null;
  const timestamp = profile.emailVerified.getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

export async function markProviderVerifiedEmail(input: {
  identityStore: AuthIdentityStore;
  userId: string | null | undefined;
  userEmail: string | null | undefined;
  profile: unknown;
  now?: number;
}): Promise<void> {
  if (!input.userId) return;

  const verifiedAt = providerEmailVerifiedTimestamp({
    userEmail: input.userEmail,
    profile: input.profile,
  });
  if (verifiedAt === null) return;

  await input.identityStore.markEmailVerifiedIfUnset({
    userId: input.userId,
    verifiedAt,
    ...(input.now === undefined ? {} : { now: input.now }),
  });
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized ? normalized : null;
}
