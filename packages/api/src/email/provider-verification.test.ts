import { describe, expect, it, vi } from 'vitest';
import type { AuthIdentityStore } from '@provon/auth/identity/store';
import {
  markProviderVerifiedEmail,
  providerEmailVerifiedTimestamp,
} from './provider-verification.js';

describe('providerEmailVerifiedTimestamp', () => {
  it('accepts provider verification only for the same email address', () => {
    const verifiedAt = new Date(1_700_000_000_000);

    expect(
      providerEmailVerifiedTimestamp({
        userEmail: 'User@Example.com',
        profile: {
          email: 'user@example.com',
          emailVerified: verifiedAt,
        },
      }),
    ).toBe(verifiedAt.getTime());
  });

  it('does not verify the user when the provider email belongs to another address', () => {
    expect(
      providerEmailVerifiedTimestamp({
        userEmail: 'user@example.com',
        profile: {
          email: 'other@example.com',
          emailVerified: new Date(),
        },
      }),
    ).toBeNull();
  });

  it('requires an explicit provider verification timestamp', () => {
    expect(
      providerEmailVerifiedTimestamp({
        userEmail: 'user@example.com',
        profile: {
          email: 'user@example.com',
        },
      }),
    ).toBeNull();
  });
});

describe('markProviderVerifiedEmail', () => {
  function createIdentityStore() {
    const markEmailVerifiedIfUnset = vi.fn(async () => {});
    return {
      markEmailVerifiedIfUnset,
      store: { markEmailVerifiedIfUnset } as unknown as AuthIdentityStore,
    };
  }

  it('records provider verification through the identity store', async () => {
    const { store, markEmailVerifiedIfUnset } = createIdentityStore();
    const verifiedAt = new Date(1_700_000_000_000);

    await markProviderVerifiedEmail({
      identityStore: store,
      userId: 'user_1',
      userEmail: 'user@example.com',
      profile: { email: 'user@example.com', emailVerified: verifiedAt },
      now: 1_700_000_500_000,
    });

    expect(markEmailVerifiedIfUnset).toHaveBeenCalledWith({
      userId: 'user_1',
      verifiedAt: verifiedAt.getTime(),
      now: 1_700_000_500_000,
    });
  });

  it('omits `now` so the adapter supplies its own clock', async () => {
    const { store, markEmailVerifiedIfUnset } = createIdentityStore();

    await markProviderVerifiedEmail({
      identityStore: store,
      userId: 'user_1',
      userEmail: 'user@example.com',
      profile: { email: 'user@example.com', emailVerified: new Date(1_700_000_000_000) },
    });

    expect(markEmailVerifiedIfUnset).toHaveBeenCalledWith({
      userId: 'user_1',
      verifiedAt: 1_700_000_000_000,
    });
  });

  it('does not touch the store without a user id or a verified provider email', async () => {
    const { store, markEmailVerifiedIfUnset } = createIdentityStore();

    await markProviderVerifiedEmail({
      identityStore: store,
      userId: null,
      userEmail: 'user@example.com',
      profile: { email: 'user@example.com', emailVerified: new Date() },
    });
    await markProviderVerifiedEmail({
      identityStore: store,
      userId: 'user_1',
      userEmail: 'user@example.com',
      profile: { email: 'other@example.com', emailVerified: new Date() },
    });

    expect(markEmailVerifiedIfUnset).not.toHaveBeenCalled();
  });
});
