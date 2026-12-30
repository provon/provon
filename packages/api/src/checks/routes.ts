import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import type { CheckService } from './check-service.js';

export interface ChecksRoutesOptions {
  authResolver?: AuthResolver;
  checkService: CheckService;
}

/**
 * Project-scoped routes for check rules delivered to agents.
 *
 * Enabled rules are rendered as context and a skill document; the agent
 * decides which rules apply to its current task.
 */
export function createChecksRoutes(options: ChecksRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();

  app.get('/v1/projects/:projectId/checks/context', async (c) => {
    const ctx = await resolveAccess(c);
    if (isResponse(ctx)) return ctx;
    return c.json(await options.checkService.getContext(ctx.projectId));
  });

  async function resolveAccess(c: Context): Promise<RequestContext | Response> {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    return (
      requireApiKeyCapabilityOrProjectPermission(requestContext, 'checks:read', 'project:read') ??
      requestContext
    );
  }

  return app;
}
