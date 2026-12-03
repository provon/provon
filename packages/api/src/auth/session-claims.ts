import type { JWT } from '@auth/core/jwt';

export const AUTH_SESSION_ISSUED_AT_CLAIM = 'provon_session_issued_at';

export function isJwtSessionFresh(token: JWT, sessionValidAfter: number): boolean {
  if (!Number.isFinite(sessionValidAfter) || sessionValidAfter <= 0) return true;
  const issuedAt = jwtSessionIssuedAtMs(token);
  return issuedAt !== null && issuedAt >= sessionValidAfter;
}

export function jwtSessionIssuedAtMs(token: JWT): number | null {
  const issuedAt = token[AUTH_SESSION_ISSUED_AT_CLAIM];
  if (typeof issuedAt === 'number' && Number.isFinite(issuedAt)) return issuedAt;
  if (typeof token.iat === 'number' && Number.isFinite(token.iat)) return token.iat * 1000;
  return null;
}
