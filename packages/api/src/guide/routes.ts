import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import {
  isResponse,
  requireApiKeyCapability,
  requireApiKeyCapabilityOrProjectPermission,
  resolveOrganizationApiKey,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { organizationSessionRoute } from '../session/organization-session-route.js';
import type { SessionRouteServices } from '../session/route-options.js';
import type { GuidesService } from './guides-service.js';

export interface GuidesRoutesOptions {
  authResolver?: AuthResolver;
  sessionServices?: SessionRouteServices;
  guidesService: GuidesService;
}

/**
 * Guides are organization configuration delivered to agents as context and a
 * skill document; the agent decides which guides apply to its current task.
 * Project-qualified routes resolve the project's organization so task and
 * interactive sessions keep their project context.
 */
export function createGuidesRoutes(options: GuidesRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();

  app.get('/v1/guides/context', async (c) => {
    const ctx = await resolveOrganizationApiKey(authResolver, c.req.raw);
    if (isResponse(ctx)) return ctx;
    const denied = requireApiKeyCapability(ctx, 'guides:read');
    if (denied) return denied;
    return c.json(await options.guidesService.getContext(ctx.organizationId));
  });

  app.get('/v1/projects/:projectId/guides/context', async (c) => {
    const ctx = await resolveAccess(c);
    if (isResponse(ctx)) return ctx;
    return c.json(await options.guidesService.getContext(ctx.organizationId));
  });

  app.get('/v1/organizations/:organizationId/guides/context', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:read',
      async () => c.json(await options.guidesService.getContext(c.req.param('organizationId'))),
    ),
  );

  async function resolveAccess(c: Context): Promise<RequestContext | Response> {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    return (
      requireApiKeyCapabilityOrProjectPermission(requestContext, 'guides:read', 'project:read') ??
      requestContext
    );
  }

  return app;
}
