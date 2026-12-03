import { describe, expect, it } from 'vitest';
import {
  createPkceChallenge,
  extractBearerAccessToken,
  isLoopbackRedirectUri,
  isValidPkceVerifier,
  mintAccessTokenSecret,
  createAccessGrantId,
  createAuthorizationCodeGrantId,
  mintAuthorizationCodeSecret,
  mintRefreshTokenSecret,
} from './grant-store.js';

describe('user delegated access primitives', () => {
  it('accepts RFC 7636 verifiers and derives an S256 challenge', async () => {
    const verifier = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~';

    expect(isValidPkceVerifier(verifier)).toBe(true);
    await expect(createPkceChallenge(verifier)).resolves.toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('accepts only loopback HTTP redirects without fragments or credentials', () => {
    expect(isLoopbackRedirectUri('http://127.0.0.1:43123/callback')).toBe(true);
    expect(isLoopbackRedirectUri('http://localhost:43123/callback')).toBe(true);
    expect(isLoopbackRedirectUri('https://127.0.0.1:43123/callback')).toBe(false);
    expect(isLoopbackRedirectUri('http://example.com/callback')).toBe(false);
    expect(isLoopbackRedirectUri('http://user@localhost:43123/callback')).toBe(false);
  });

  it('keeps user access tokens distinct from project API keys', () => {
    expect(extractBearerAccessToken('Bearer uat_provon_user')).toBe('uat_provon_user');
    expect(extractBearerAccessToken('Bearer sk_provon_project')).toBeNull();
  });
});

describe('Native token plaintexts and grant row-record ids', () => {
  it('mints three native token plaintexts with their prefix plus a 40-character base62 body', () => {
    expect(mintAuthorizationCodeSecret()).toMatch(/^uac_provon_[0-9A-Za-z]{40}$/);
    expect(mintAccessTokenSecret()).toMatch(/^uat_provon_[0-9A-Za-z]{40}$/);
    expect(mintRefreshTokenSecret()).toMatch(/^urt_provon_[0-9A-Za-z]{40}$/);
  });

  it('mints authorization-code and access-grant row ids as their prefix plus a 32-character UUIDv7 hex body', () => {
    expect(createAuthorizationCodeGrantId()).toMatch(/^auac[0-9a-f]{32}$/);
    expect(createAccessGrantId()).toMatch(/^auag[0-9a-f]{32}$/);
  });

  it('mints distinct access-token plaintexts on repeated calls', () => {
    const secrets = new Set<string>();
    for (let index = 0; index < 200; index += 1) secrets.add(mintAccessTokenSecret());
    expect(secrets.size).toBe(200);
  });
});
