import { encode } from '@auth/core/jwt';
import type { AuthIdentityUserRecord } from '@provon/auth/identity/store';
import type { AuthProviderEnvironment } from './auth-providers/index.js';
import { serializeSetCookie } from '../http/cookies.js';
import { authPublicRequest } from './config.js';
import { AUTH_SESSION_ISSUED_AT_CLAIM } from './session-claims.js';
import { resolveAuthSessionCookie } from './session-cookies.js';

/** Matches AuthJS's default 30-day JWT session lifetime. */
export const DESKTOP_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export interface DesktopSessionIssuer {
  issue(user: AuthIdentityUserRecord, request: Request): Promise<{ setCookie: string }>;
}

/**
 * Mints the same encrypted AuthJS session token a browser login produces, so
 * the desktop app can hand the system browser's authenticated session back to
 * its embedded Workbench without asking the user to sign in twice.
 */
export function createDesktopSessionIssuer(input: {
  secret: string;
  env: AuthProviderEnvironment;
  trustHost?: boolean;
  now?: () => number;
}): DesktopSessionIssuer {
  const now = input.now ?? (() => Date.now());
  return {
    async issue(user, request) {
      const issuedAt = now();
      // Only the public origin matters for cookie identity. Drop the body so a
      // request whose form was already consumed by the code exchange can still
      // be rebuilt when trustHost resolves forwarded headers.
      const publicRequest = authPublicRequest(
        new Request(request.url, { headers: request.headers }),
        input.env,
        input.trustHost,
      );
      const cookie = resolveAuthSessionCookie(input.env, new URL(publicRequest.url));
      const token = await encode({
        token: {
          sub: user.id,
          name: user.name,
          email: user.email,
          picture: user.image,
          [AUTH_SESSION_ISSUED_AT_CLAIM]: issuedAt,
        },
        secret: input.secret,
        salt: cookie.name,
        maxAge: DESKTOP_SESSION_MAX_AGE_SECONDS,
      });
      return {
        setCookie: serializeSetCookie(cookie.name, token, {
          ...cookie.options,
          maxAge: DESKTOP_SESSION_MAX_AGE_SECONDS,
          expires: new Date(issuedAt + DESKTOP_SESSION_MAX_AGE_SECONDS * 1000),
        }),
      };
    },
  };
}
