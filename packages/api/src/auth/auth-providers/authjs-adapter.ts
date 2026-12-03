import type { Adapter, AdapterAccount, AdapterUser } from '@auth/core/adapters';
import { decryptSecret, encryptSecret } from '@provon/auth/crypto/secret-sealing';
import { createAuthUserId } from '@provon/auth/users/user-store';
import type {
  AuthFederatedAccountRecord,
  AuthIdentityStore,
  AuthIdentityUserRecord,
} from '@provon/auth/identity/store';

const AUTH_ACCOUNT_TOKEN_NAMESPACE = 'auth-oauth-account-tokens';

type AccountTokenField =
  | 'refresh_token'
  | 'access_token'
  | 'id_token'
  | 'oauth_token_secret'
  | 'oauth_token';

type AdapterAccountWithOAuth1Tokens = AdapterAccount & {
  oauth_token_secret?: unknown;
  oauth_token?: unknown;
};

interface EncryptedAccountTokens {
  encryptedRefreshToken: string | null;
  encryptedAccessToken: string | null;
  encryptedIdToken: string | null;
  encryptedOauthTokenSecret: string | null;
  encryptedOauthToken: string | null;
}

export interface CreateAuthJsAdapterOptions {
  identityStore: AuthIdentityStore;
  authSecret: string;
}

function userFromRecord(record: AuthIdentityUserRecord): AdapterUser {
  return {
    id: record.id,
    email: record.email,
    name: record.name,
    emailVerified: record.emailVerified === null ? null : new Date(record.emailVerified),
    image: record.image,
  };
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function nullableDateTimestamp(value: Date | null | undefined): number | null {
  if (!value) return null;
  const timestamp = value.getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

/**
 * Maps between AuthJS's adapter shape and the `AuthIdentityStore` port.
 *
 * This module owns exactly two things: the translation to and from AuthJS
 * types, and the encryption of provider tokens — the auth secret stays here and
 * never reaches persistence. All SQL lives behind the port.
 */
export function createAuthJsAdapter({
  identityStore,
  authSecret,
}: CreateAuthJsAdapterOptions): Adapter {
  return {
    async createUser(user) {
      const id = user.id ?? createAuthUserId();
      const emailVerified = nullableDateTimestamp(user.emailVerified);
      const record: AuthIdentityUserRecord = {
        id,
        email: user.email,
        name: user.name ?? null,
        emailVerified,
        image: user.image ?? null,
      };
      await identityStore.createUser(record);
      return userFromRecord(record);
    },

    async getUser(id) {
      const record = await identityStore.findUserById(id);
      return record ? userFromRecord(record) : null;
    },

    async getUserByEmail(email) {
      const record = await identityStore.findUserByEmail(email);
      return record ? userFromRecord(record) : null;
    },

    async getUserByAccount({ provider, providerAccountId }) {
      const record = await identityStore.findUserByFederatedAccount({
        provider,
        providerAccountId,
      });
      return record ? userFromRecord(record) : null;
    },

    async updateUser(user) {
      if (!user.id) throw new Error('User id is required');
      const current = await identityStore.findUserById(user.id);
      if (!current) throw new Error('User not found');
      const next = { ...userFromRecord(current), ...user };
      await identityStore.updateUser(user.id, {
        email: next.email,
        name: next.name ?? null,
        emailVerified: nullableDateTimestamp(next.emailVerified),
        image: next.image ?? null,
      });
      return next as AdapterUser;
    },

    async deleteUser(userId) {
      await identityStore.deleteUser(userId);
    },

    async linkAccount(account) {
      const encryptedTokens = await encryptAccountTokens(authSecret, account);
      await identityStore.linkFederatedAccount({
        userId: account.userId,
        type: account.type,
        provider: account.provider,
        providerAccountId: account.providerAccountId,
        expiresAt: account.expires_at ?? null,
        tokenType: nullableString(account.token_type),
        scope: nullableString(account.scope),
        sessionState: nullableString(account.session_state),
        ...encryptedTokens,
      });
      return account;
    },

    async unlinkAccount({ provider, providerAccountId }) {
      await identityStore.unlinkFederatedAccount({ provider, providerAccountId });
    },

    async getAccount(providerAccountId, provider) {
      const record = await identityStore.findFederatedAccount({ provider, providerAccountId });
      return record ? accountFromRecord(authSecret, record) : null;
    },
  };
}

async function encryptAccountTokens(
  authSecret: string,
  account: AdapterAccount,
): Promise<EncryptedAccountTokens> {
  const [
    encryptedRefreshToken,
    encryptedAccessToken,
    encryptedIdToken,
    encryptedOauthTokenSecret,
    encryptedOauthToken,
  ] = await Promise.all([
    encryptNullableAccountToken(authSecret, account, 'refresh_token'),
    encryptNullableAccountToken(authSecret, account, 'access_token'),
    encryptNullableAccountToken(authSecret, account, 'id_token'),
    encryptNullableAccountToken(authSecret, account, 'oauth_token_secret'),
    encryptNullableAccountToken(authSecret, account, 'oauth_token'),
  ]);

  return {
    encryptedRefreshToken,
    encryptedAccessToken,
    encryptedIdToken,
    encryptedOauthTokenSecret,
    encryptedOauthToken,
  };
}

async function accountFromRecord(
  authSecret: string,
  record: AuthFederatedAccountRecord,
): Promise<AdapterAccount> {
  const accountIdentity = {
    userId: record.userId,
    provider: record.provider,
    providerAccountId: record.providerAccountId,
  };
  const [refreshToken, accessToken, idToken, oauthTokenSecret, oauthToken] = await Promise.all([
    decryptNullableAccountToken(
      authSecret,
      accountIdentity,
      'refresh_token',
      record.encryptedRefreshToken,
    ),
    decryptNullableAccountToken(
      authSecret,
      accountIdentity,
      'access_token',
      record.encryptedAccessToken,
    ),
    decryptNullableAccountToken(authSecret, accountIdentity, 'id_token', record.encryptedIdToken),
    decryptNullableAccountToken(
      authSecret,
      accountIdentity,
      'oauth_token_secret',
      record.encryptedOauthTokenSecret,
    ),
    decryptNullableAccountToken(
      authSecret,
      accountIdentity,
      'oauth_token',
      record.encryptedOauthToken,
    ),
  ]);

  return {
    userId: record.userId,
    type: record.type as AdapterAccount['type'],
    provider: record.provider,
    providerAccountId: record.providerAccountId,
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
    ...(accessToken ? { access_token: accessToken } : {}),
    ...(record.expiresAt !== null ? { expires_at: record.expiresAt } : {}),
    ...(record.tokenType ? { token_type: record.tokenType } : {}),
    ...(record.scope ? { scope: record.scope } : {}),
    ...(idToken ? { id_token: idToken } : {}),
    ...(record.sessionState ? { session_state: record.sessionState } : {}),
    ...(oauthTokenSecret ? { oauth_token_secret: oauthTokenSecret } : {}),
    ...(oauthToken ? { oauth_token: oauthToken } : {}),
  } as AdapterAccount;
}

async function encryptNullableAccountToken(
  authSecret: string,
  account: AdapterAccount,
  field: AccountTokenField,
): Promise<string | null> {
  const secret = nullableString(accountTokenValue(account, field));
  if (secret === null) return null;
  return encryptSecret({
    keyMaterial: authSecret,
    namespace: AUTH_ACCOUNT_TOKEN_NAMESPACE,
    scope: accountTokenScope(account, field),
    secret,
  });
}

async function decryptNullableAccountToken(
  authSecret: string,
  account: Pick<AdapterAccount, 'userId' | 'provider' | 'providerAccountId'>,
  field: AccountTokenField,
  encryptedSecret: string | null,
): Promise<string | null> {
  if (!encryptedSecret) return null;
  return decryptSecret({
    keyMaterial: authSecret,
    namespace: AUTH_ACCOUNT_TOKEN_NAMESPACE,
    scope: accountTokenScope(account, field),
    encryptedSecret,
  });
}

function accountTokenValue(account: AdapterAccount, field: AccountTokenField): unknown {
  const oauthAccount = account as AdapterAccountWithOAuth1Tokens;
  if (field === 'refresh_token') return account.refresh_token;
  if (field === 'access_token') return account.access_token;
  if (field === 'id_token') return account.id_token;
  if (field === 'oauth_token_secret') return oauthAccount.oauth_token_secret;
  return oauthAccount.oauth_token;
}

function accountTokenScope(
  account: Pick<AdapterAccount, 'userId' | 'provider' | 'providerAccountId'>,
  field: AccountTokenField,
): string {
  return JSON.stringify([account.userId, account.provider, account.providerAccountId, field]);
}
