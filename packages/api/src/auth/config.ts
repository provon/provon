import type { AuthConfig } from '@auth/core';
import { AUTH_BACKEND_BASE_PATH, SIGN_IN_UI_PATH } from '@provon/auth/paths';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { loadWorkspaceSessionStateForUser } from '@provon/meta-store/workspace/summary-store';
import { createDrizzleAuthIdentityStore } from '@provon/meta-store/auth/auth-identity-store';
import { createAuthJsAdapter } from './auth-providers/authjs-adapter.js';
import type { MetaDatabaseConnection } from '../host-adapters/meta-database.js';
import type { SessionUser } from '@provon/tenancy/session-user';
import { markProviderVerifiedEmail } from '../email/provider-verification.js';
import { createAuthProviders, type AuthProviderEnvironment } from './auth-providers/index.js';
import { AUTH_SESSION_ISSUED_AT_CLAIM, isJwtSessionFresh } from './session-claims.js';
import { parseWorkbenchOrigins } from './workbench-origins.js';
import { restoreTrustedPublicOrigin } from './public-origin.js';
import {
  authCookieDomain,
  authSessionCookieName,
  DEFAULT_SECURE_SESSION_COOKIE_NAME,
} from './session-cookies.js';

const workspaceOrganizations = Symbol('workspaceOrganizations');

export interface CreateAuthConfigOptions {
  metaDatabase: MetaDatabaseConnection;
  secret: string;
  trustHost?: boolean;
  env?: AuthProviderEnvironment;
}

export interface AuthConfigResult {
  config: AuthConfig;
  metaDatabase: MetaDatabaseConnection;
}

export function createAuthConfig({
  metaDatabase,
  secret,
  trustHost,
  env = process.env,
}: CreateAuthConfigOptions): AuthConfigResult {
  const metaDb = metaDatabase.drizzle as MetaDb;
  const identityStore = createDrizzleAuthIdentityStore({ db: metaDb });
  const debugMode =
    (env as Record<string, string>)?.DEBUG_AUTH === 'true' ||
    (env as Record<string, string>)?.NODE_ENV === 'development' ||
    process.env.NODE_ENV === 'development' ||
    process.env.DEBUG_AUTH === 'true';
  const effectiveTrustHost = trustHost ?? shouldTrustHost(env);
  const cookieDomain = authCookieDomain(env);
  const sessionCookieName = authSessionCookieName(env);
  const workbenchOrigin = normalizedWorkbenchOrigin(env);

  // Authorization uses current membership rows on every request. The session
  // provider deduplicates resolution within one request, not across requests.

  const config = {
    adapter: createAuthJsAdapter({ identityStore, authSecret: secret }),
    providers: createAuthProviders(metaDatabase.sql, env),
    session: {
      strategy: 'jwt',
    },
    pages: {
      // Auth failures return to the sign-in page, which renders the `error`
      // query parameter instead of owning a separate error route.
      signIn: SIGN_IN_UI_PATH,
      error: SIGN_IN_UI_PATH,
    },
    trustHost: effectiveTrustHost,
    secret,
    basePath: AUTH_BACKEND_BASE_PATH,
    ...(cookieDomain || sessionCookieName
      ? {
          cookies: {
            sessionToken: {
              name: sessionCookieName ?? DEFAULT_SECURE_SESSION_COOKIE_NAME,
              options: {
                ...(cookieDomain ? { domain: cookieDomain } : {}),
                httpOnly: true,
                sameSite: 'lax' as const,
                path: '/',
                secure: true,
              },
            },
          },
        }
      : {}),
    debug: debugMode,
    logger: {
      error(error) {
        console.error('[auth][error] AuthJS Error:', error);
      },
      warn(code) {
        console.warn('[auth][warn] AuthJS Warning Code:', code);
      },
      debug(message, metadata) {
        console.log('[auth][debug] AuthJS Debug Message:', message, metadata);
      },
    },
    events: {
      async linkAccount({ user, profile }) {
        await markProviderVerifiedEmail({
          identityStore,
          userId: user.id,
          userEmail: user.email,
          profile,
        });
      },
    },
    callbacks: {
      async redirect({ url, baseUrl }) {
        const target = new URL(url, baseUrl);
        if (target.origin === new URL(baseUrl).origin) return target.toString();
        if (workbenchOrigin && target.origin === workbenchOrigin) return target.toString();
        return workbenchOrigin ?? baseUrl;
      },
      async jwt({ token, user }) {
        if (user?.id) {
          token.sub = user.id;
          token[AUTH_SESSION_ISSUED_AT_CLAIM] = Date.now();
        }

        const userId = token.sub;
        if (!userId) return null;

        const sessionState = await loadWorkspaceSessionStateForUser(metaDb, userId);
        if (!sessionState) return null;
        if (!isJwtSessionFresh(token, sessionState.sessionValidAfter)) return null;

        // Refresh profile claims from the current user row so saved account
        // changes show up without requiring a new sign-in.
        token.name = sessionState.name;
        token.email = sessionState.email;
        token.picture = sessionState.image;
        Object.defineProperty(token, workspaceOrganizations, {
          value: sessionState.organizations,
          enumerable: false,
          configurable: true,
        });
        return token;
      },
      async session({ session, token }) {
        const userId = token.sub;
        if (session.user && userId) {
          const sessionUser = session.user as typeof session.user & Partial<SessionUser>;
          sessionUser.id = userId;
          sessionUser.organizations =
            (
              token as typeof token & {
                [workspaceOrganizations]?: SessionUser['organizations'];
              }
            )[workspaceOrganizations] ?? [];
          sessionUser.canCreateOrganizations = true;
        }
        return session;
      },
    },
  } satisfies AuthConfig;

  return { config, metaDatabase };
}

/**
 * Restores the trusted public origin of an auth request from forwarded headers.
 * Shared by the AuthJS handler and the desktop session issuer so both resolve
 * the same public URL (and therefore the same session cookie identity).
 */
export function authPublicRequest(
  request: Request,
  env: AuthProviderEnvironment,
  trustHost?: boolean,
): Request {
  return restoreTrustedPublicOrigin(request, {
    trustHost: trustHost ?? shouldTrustHost(env),
    allowedOrigins: authPublicOrigins(env),
  });
}

export function normalizedWorkbenchOrigin(env: AuthProviderEnvironment): string | undefined {
  return parseWorkbenchOrigins(
    (env as Record<string, string | undefined>).PROVON_WORKBENCH_ORIGINS,
  )[0];
}

export function authPublicOrigins(env: AuthProviderEnvironment): string[] {
  const source = env as Record<string, string | undefined>;
  const explicitOrigins = parseWorkbenchOrigins(
    [source.PROVON_AUTH_ORIGIN, source.AUTH_URL].filter(Boolean).join(','),
  );
  if (explicitOrigins.length > 0) return explicitOrigins;
  return parseWorkbenchOrigins(source.PROVON_WORKBENCH_ORIGINS);
}

export function workbenchUiUrl(env: AuthProviderEnvironment, pathname: string): string {
  const origin = normalizedWorkbenchOrigin(env);
  return origin ? new URL(pathname, origin).toString() : pathname;
}

function shouldTrustHost(env: AuthProviderEnvironment): boolean {
  const source = env as Record<string, string | undefined>;
  const explicit = source.PROVON_AUTH_TRUST_HOST ?? source.AUTH_TRUST_HOST;
  if (explicit !== undefined) return explicit === 'true' || explicit === '1';
  return isDevelopmentEnv(env);
}

function isDevelopmentEnv(env: AuthProviderEnvironment): boolean {
  return (
    (env as Record<string, string>)?.NODE_ENV === 'development' ||
    process.env.NODE_ENV === 'development'
  );
}
