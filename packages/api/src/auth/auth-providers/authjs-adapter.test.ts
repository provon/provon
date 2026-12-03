import { describe, expect, it } from 'vitest';
import type {
  AuthFederatedAccountRecord,
  AuthIdentityStore,
  AuthIdentityUserRecord,
} from '@provon/auth/identity/store';
import { createAuthJsAdapter } from './authjs-adapter.js';

describe('createAuthJsAdapter', () => {
  it('preserves unverified OAuth users instead of defaulting to now', async () => {
    const { adapter, store } = createAdapter();
    const createUser = adapter.createUser;
    if (!createUser) throw new Error('Adapter createUser is not configured');

    const created = await createUser({
      id: 'user_1',
      email: 'user@example.com',
      name: null,
      emailVerified: null,
      image: null,
    });

    expect(store.users.get('user_1')).toMatchObject({ emailVerified: null });
    expect(created.emailVerified).toBeNull();
  });

  it('stores explicit email verification timestamps', async () => {
    const { adapter, store } = createAdapter();
    const createUser = adapter.createUser;
    if (!createUser) throw new Error('Adapter createUser is not configured');
    const verifiedAt = new Date(1_700_000_000_000);

    const created = await createUser({
      id: 'user_1',
      email: 'user@example.com',
      name: null,
      emailVerified: verifiedAt,
      image: null,
    });

    expect(store.users.get('user_1')).toMatchObject({ emailVerified: verifiedAt.getTime() });
    expect(created.emailVerified?.getTime()).toBe(verifiedAt.getTime());
  });

  it('encrypts provider tokens before they reach the store and decrypts on read', async () => {
    const { adapter, store } = createAdapter();
    const linkAccount = adapter.linkAccount;
    const getAccount = adapter.getAccount;
    if (!linkAccount || !getAccount) throw new Error('Adapter account methods are not configured');

    await linkAccount({
      userId: 'user_1',
      type: 'oauth',
      provider: 'github',
      providerAccountId: 'gh_1',
      access_token: 'plaintext-access',
      refresh_token: 'plaintext-refresh',
      expires_at: 1_700_000_000,
      token_type: 'bearer',
      scope: 'read:user',
    });

    const stored = store.accounts.get('github:gh_1');
    // The port must never see plaintext secrets.
    expect(stored?.encryptedAccessToken).not.toBe('plaintext-access');
    expect(stored?.encryptedAccessToken).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain('plaintext-access');
    expect(JSON.stringify(stored)).not.toContain('plaintext-refresh');
    // Provider expiry stays in the provider's own unit (seconds), untouched.
    expect(stored?.expiresAt).toBe(1_700_000_000);

    const roundTripped = await getAccount('gh_1', 'github');
    expect(roundTripped).toMatchObject({
      userId: 'user_1',
      provider: 'github',
      providerAccountId: 'gh_1',
      access_token: 'plaintext-access',
      refresh_token: 'plaintext-refresh',
      expires_at: 1_700_000_000,
      token_type: 'bearer',
      scope: 'read:user',
    });
  });
});

interface FakeStoreState {
  users: Map<string, AuthIdentityUserRecord>;
  accounts: Map<string, AuthFederatedAccountRecord>;
}

function createAdapter() {
  const state: FakeStoreState = {
    users: new Map(),
    accounts: new Map(),
  };
  const key = (ref: { provider: string; providerAccountId: string }) =>
    `${ref.provider}:${ref.providerAccountId}`;

  const identityStore: AuthIdentityStore = {
    async createUser(user) {
      state.users.set(user.id, user);
    },
    async findUserById(id) {
      return state.users.get(id) ?? null;
    },
    async findUserByEmail(email) {
      const lowered = email.toLowerCase();
      return [...state.users.values()].find((user) => user.email.toLowerCase() === lowered) ?? null;
    },
    async findUserByFederatedAccount(ref) {
      const account = state.accounts.get(key(ref));
      return account ? (state.users.get(account.userId) ?? null) : null;
    },
    async updateUser(id, patch) {
      const current = state.users.get(id);
      if (current) state.users.set(id, { ...current, ...patch });
    },
    async deleteUser(id) {
      state.users.delete(id);
    },
    async markEmailVerifiedIfUnset({ userId, verifiedAt }) {
      const current = state.users.get(userId);
      if (current && current.emailVerified === null) {
        state.users.set(userId, { ...current, emailVerified: verifiedAt });
      }
    },
    async linkFederatedAccount(account) {
      state.accounts.set(key(account), account);
    },
    async unlinkFederatedAccount(ref) {
      state.accounts.delete(key(ref));
    },
    async findFederatedAccount(ref) {
      return state.accounts.get(key(ref)) ?? null;
    },
  };

  return {
    adapter: createAuthJsAdapter({ identityStore, authSecret: 'test-secret' }),
    store: state,
  };
}
