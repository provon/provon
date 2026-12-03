/**
 * Federated-identity persistence port.
 *
 * These two record kinds — users and upstream provider accounts — are the
 * persistence boundary that an external identity provider integration sits on.
 * Sessions are stateless JWTs (no server-side session row), and email
 * verification lives in the separate `auth_email_tokens` system, so neither has
 * a row kind here. The vocabulary is auth-domain vocabulary, so it is declared
 * here; the SQL that satisfies it belongs to `@provon/meta-store`, and the
 * provider-specific shape mapping (AuthJS, OIDC, ...) belongs to `@provon/api`.
 *
 * Provider tokens cross this boundary **already encrypted**. Encryption is keyed
 * on the deployment auth secret, and a persistence adapter has no business
 * holding that secret, so the caller encrypts before writing and decrypts after
 * reading.
 */

export interface AuthIdentityUserRecord {
  id: string;
  email: string;
  name: string | null;
  /** Unix milliseconds, or `null` when the address is unverified. */
  emailVerified: number | null;
  image: string | null;
}

/** A link to an account at an upstream identity provider. */
export interface AuthFederatedAccountRecord {
  userId: string;
  type: string;
  provider: string;
  providerAccountId: string;
  encryptedRefreshToken: string | null;
  encryptedAccessToken: string | null;
  /** Provider-supplied expiry, in Unix *seconds*, as the provider reports it. */
  expiresAt: number | null;
  tokenType: string | null;
  scope: string | null;
  encryptedIdToken: string | null;
  sessionState: string | null;
  encryptedOauthTokenSecret: string | null;
  encryptedOauthToken: string | null;
}

export interface AuthFederatedAccountRef {
  provider: string;
  providerAccountId: string;
}

export interface AuthIdentityUserPatch {
  email: string;
  name: string | null;
  emailVerified: number | null;
  image: string | null;
}

export interface AuthIdentityStore {
  createUser(user: AuthIdentityUserRecord, now?: number): Promise<void>;
  findUserById(id: string): Promise<AuthIdentityUserRecord | null>;
  /** Matches case-insensitively; addresses are compared, not byte-equal. */
  findUserByEmail(email: string): Promise<AuthIdentityUserRecord | null>;
  findUserByFederatedAccount(ref: AuthFederatedAccountRef): Promise<AuthIdentityUserRecord | null>;
  updateUser(id: string, patch: AuthIdentityUserPatch, now?: number): Promise<void>;
  deleteUser(id: string): Promise<void>;
  /**
   * Records provider-asserted verification without overwriting an existing
   * timestamp, so the earliest proof of control is the one that is kept.
   */
  markEmailVerifiedIfUnset(input: {
    userId: string;
    verifiedAt: number;
    now?: number;
  }): Promise<void>;

  /** Inserts, or replaces the existing link for the same provider account. */
  linkFederatedAccount(account: AuthFederatedAccountRecord, now?: number): Promise<void>;
  unlinkFederatedAccount(ref: AuthFederatedAccountRef): Promise<void>;
  findFederatedAccount(ref: AuthFederatedAccountRef): Promise<AuthFederatedAccountRecord | null>;
}
