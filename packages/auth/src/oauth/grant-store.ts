/**
 * OAuth 2.0 authorization code grants with PKCE, for native clients.
 *
 * This is the standard flow from RFC 6749 §4.1 hardened per RFC 7636 (PKCE)
 * and RFC 8252 (native apps: loopback redirect, public client, no secret).
 * Names here follow those RFCs rather than inventing local vocabulary, so the
 * code reads the same way as the specs it implements and as the CLI's
 * `provon auth login` flow that drives it.
 */
import { randomBase62, sha256Base64Url } from '@provon/auth/crypto/material';
import type { Version7Options } from 'uuid';
import { createPrefixedAuthId } from '../identity/uuid-v7.js';

export const PROVON_AUTHORIZATION_CODE_PREFIX = 'uac_provon_';
export const PROVON_ACCESS_TOKEN_PREFIX = 'uat_provon_';
export const PROVON_REFRESH_TOKEN_PREFIX = 'urt_provon_';
export const PROVON_CLI_CLIENT_ID = 'provon-cli';
export const PROVON_DESKTOP_CLIENT_ID = 'provon-desktop';

export const AUTHORIZATION_CODE_TTL_MS = 5 * 60 * 1000;
export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Authorization-code row-record id prefix (a separate namespace from the one-time `uac_provon_` plaintext). */
export const AUTHORIZATION_CODE_GRANT_ID_PREFIX = 'auac';
/** Access-grant row-record id prefix (a separate namespace from access/refresh plaintext tokens). */
export const ACCESS_GRANT_ID_PREFIX = 'auag';

/** Mint the authorization-code row-record id: `auac` prefix + UUIDv7 body. */
export function createAuthorizationCodeGrantId(options?: Version7Options): string {
  return createPrefixedAuthId(AUTHORIZATION_CODE_GRANT_ID_PREFIX, options);
}

/** Mint the access-grant row-record id: `auag` prefix + UUIDv7 body. */
export function createAccessGrantId(options?: Version7Options): string {
  return createPrefixedAuthId(ACCESS_GRANT_ID_PREFIX, options);
}

/** Random-body length for native token plaintexts (base62 characters). */
const NATIVE_TOKEN_SECRET_RANDOM_LENGTH = 40;

/** Mint the one-time authorization-code plaintext: returned once in the authorization response; only its digest is persisted. */
export function mintAuthorizationCodeSecret(): string {
  return `${PROVON_AUTHORIZATION_CODE_PREFIX}${randomBase62(NATIVE_TOKEN_SECRET_RANDOM_LENGTH)}`;
}

/** Mint a native-client access-token plaintext. */
export function mintAccessTokenSecret(): string {
  return `${PROVON_ACCESS_TOKEN_PREFIX}${randomBase62(NATIVE_TOKEN_SECRET_RANDOM_LENGTH)}`;
}

/** Mint a native-client refresh-token plaintext. */
export function mintRefreshTokenSecret(): string {
  return `${PROVON_REFRESH_TOKEN_PREFIX}${randomBase62(NATIVE_TOKEN_SECRET_RANDOM_LENGTH)}`;
}

export interface AuthorizationCodeInput {
  id: string;
  codeHash: string;
  userId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  /** Null for native clients that do not bind an initial project (the desktop client). */
  defaultProjectId: string | null;
  expiresAt: number;
  now: number;
}

export interface AccessGrantMaterial {
  id: string;
  accessTokenHash: string;
  accessTokenIssuedAt: number;
  accessTokenExpiresAt: number;
  refreshTokenHash: string;
  refreshTokenExpiresAt: number;
  now: number;
}

export interface AuthorizationCodeExchangeInput extends AccessGrantMaterial {
  codeHash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
}

export interface AuthorizationCodeSubject {
  userId: string;
  defaultProjectId: string | null;
}

export interface AuthorizationCodeConsumptionInput {
  codeHash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  now: number;
}

export interface RefreshTokenRotationInput {
  refreshTokenHash: string;
  clientId: string;
  accessTokenHash: string;
  accessTokenIssuedAt: number;
  accessTokenExpiresAt: number;
  nextRefreshTokenHash: string;
  now: number;
}

export type RefreshTokenRotation =
  | { status: 'rotated'; userId: string; refreshTokenExpiresAt: number }
  | { status: 'reused' }
  | { status: 'invalid' };

export interface AccessGrantSubject {
  grantId: string;
  userId: string;
  email: string;
  name: string | null;
  image: string | null;
}

export interface OAuthGrantStore {
  createAuthorizationCode(input: AuthorizationCodeInput): Promise<void>;
  exchangeAuthorizationCode(
    input: AuthorizationCodeExchangeInput,
  ): Promise<AuthorizationCodeSubject | null>;
  /** Atomically marks a matching authorization code consumed; returns null when it was already used, expired, or mismatched. */
  consumeAuthorizationCode(
    input: AuthorizationCodeConsumptionInput,
  ): Promise<AuthorizationCodeSubject | null>;
  rotateRefreshToken(input: RefreshTokenRotationInput): Promise<RefreshTokenRotation>;
  resolveAccessToken(input: {
    accessTokenHash: string;
    now: number;
  }): Promise<AccessGrantSubject | null>;
  recordGrantUsed(input: { grantId: string; now: number }): Promise<void>;
  revokeToken(input: { tokenHash: string; clientId: string; now: number }): Promise<boolean>;
}

export function extractBearerAccessToken(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token?.startsWith(PROVON_ACCESS_TOKEN_PREFIX) ? token : null;
}

export function isValidPkceVerifier(value: string): boolean {
  return /^[A-Za-z0-9._~-]{43,128}$/.test(value);
}

export function createPkceChallenge(verifier: string): Promise<string> {
  if (!isValidPkceVerifier(verifier)) throw new Error('Invalid PKCE verifier');
  return sha256Base64Url(verifier);
}

export function isLoopbackRedirectUri(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost') &&
      url.username === '' &&
      url.password === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}
