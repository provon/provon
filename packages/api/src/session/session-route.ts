import { type Context } from 'hono';
import { hasBearerAuthorization } from '../http/request/authorization.js';
import type { SessionUser } from '@provon/tenancy/session-user';
import { workspaceErrorResponse } from './error-response.js';
import type { ActorRouteOptions, SessionRouteServices } from './route-options.js';

export async function sessionUserForRequest(
  opts: ActorRouteOptions<SessionRouteServices>,
  request: Request,
): Promise<SessionUser | undefined> {
  if (hasBearerAuthorization(request)) return undefined;
  return opts.sessionServices?.sessionUserResolver.resolve(request);
}

export async function publicRoute(handler: () => Promise<Response>): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    return workspaceErrorResponse(error);
  }
}

export async function sessionRoute(
  c: Context,
  services: SessionRouteServices,
  handler: (user: SessionUser) => Promise<Response>,
): Promise<Response> {
  const user = await services.sessionUserResolver.resolve(c.req.raw);
  if (!user?.id) {
    return sessionRequired(c);
  }
  try {
    return await handler(user);
  } catch (error) {
    return workspaceErrorResponse(error);
  }
}

export function sessionRequired(c: Context): Response {
  return c.json(
    { error: { code: 'UNAUTHORIZED', message: 'workspace session required', details: {} } },
    401,
  );
}
