import { describe, expect, it } from 'vitest';
import {
  AUTH_SESSION_ISSUED_AT_CLAIM,
  isJwtSessionFresh,
  jwtSessionIssuedAtMs,
} from './session-claims.js';

describe('auth session claims', () => {
  it('accepts tokens when no session invalidation anchor is set', () => {
    expect(isJwtSessionFresh({}, 0)).toBe(true);
  });

  it('uses the Provon session issued-at claim before JWT iat', () => {
    const token = {
      iat: 1,
      [AUTH_SESSION_ISSUED_AT_CLAIM]: 2_000,
    };

    expect(jwtSessionIssuedAtMs(token)).toBe(2_000);
    expect(isJwtSessionFresh(token, 1_500)).toBe(true);
  });

  it('rejects tokens issued before the account session validity anchor', () => {
    expect(isJwtSessionFresh({ iat: 1 }, 1_500)).toBe(false);
  });
});
