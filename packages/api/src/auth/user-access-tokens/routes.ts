import {
  SIGN_IN_UI_PATH,
  USER_AUTHORIZATION_PATH,
  USER_AUTHORIZATION_RETURN_PATH,
  USER_ACCESS_TOKEN_PATH,
  USER_SESSION_EXCHANGE_PATH,
  USER_ACCESS_REVOCATION_PATH,
} from '@provon/auth/paths';
import type { SessionUser } from '@provon/tenancy/session-user';
import { Hono, type Context } from 'hono';
import { workbenchUiUrl } from '../config.js';
import { hasBearerAuthorization } from '../../http/request/authorization.js';
import type { UserAccessTokenService } from './service.js';

export interface UserAccessTokenRoutesOptions {
  service: UserAccessTokenService;
  getUser(request: Request): Promise<SessionUser | undefined>;
  env: Record<string, string | undefined>;
}

export function createUserAccessTokenRoutes(options: UserAccessTokenRoutesOptions): Hono {
  const app = new Hono();

  const authorize = async (c: Context) => {
    if (hasBearerAuthorization(c.req.raw)) {
      return c.json(
        {
          error: 'invalid_request',
          error_description: 'Browser session authentication is required',
        },
        401,
      );
    }
    const user = await options.getUser(c.req.raw);
    if (!user?.id) return redirectToSignIn(c, options.env);
    return options.service.authorizeForSessionUser(user, new URL(c.req.url), c.req.raw);
  };

  app.get(USER_AUTHORIZATION_PATH, authorize);
  app.post(USER_AUTHORIZATION_PATH, authorize);
  app.post(USER_ACCESS_TOKEN_PATH, (c) => options.service.exchangeToken(c.req.raw));
  app.post(USER_SESSION_EXCHANGE_PATH, (c) => options.service.exchangeSession(c.req.raw));
  app.post(USER_ACCESS_REVOCATION_PATH, (c) => options.service.revokeToken(c.req.raw));

  return app;
}

function redirectToSignIn(c: Context, env: Record<string, string | undefined>): Response {
  const requestUrl = new URL(c.req.url);
  const callbackPath = `${USER_AUTHORIZATION_RETURN_PATH}${requestUrl.search}`;
  const location = new URL(workbenchUiUrl(env, SIGN_IN_UI_PATH), requestUrl);
  location.searchParams.set('callbackUrl', callbackPath);
  const provider = requestUrl.searchParams.get('provider')?.trim() ?? '';
  if (/^[A-Za-z0-9._-]{1,64}$/.test(provider)) {
    location.searchParams.set('provider', provider);
  }
  return Response.redirect(location, 303);
}
