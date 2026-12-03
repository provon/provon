import { encodeConnectorState } from './oauth-state.js';
import { projectConnectorConfig } from './config.js';
import { Hono } from 'hono';
import type { ProjectConnectorRouteServices } from './route-services.js';
export type { ProjectConnectorRouteServices } from './route-services.js';
import { sessionRoute } from '../session/session-route.js';
import { readJsonObject } from '../http/request/payload.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { projectConnectorKindParam, projectConnectorSecret } from './inputs.js';
import {
  connectorCallbackUri,
  connectorOAuthCallback,
  connectorAuthRedirectPath,
} from './oauth.js';
import { workbenchUiUrl } from '../auth/config.js';
import { assertProjectPermission } from '../auth/session-authorization.js';

export function createProjectConnectorRoutes(services: ProjectConnectorRouteServices): Hono {
  const app = new Hono();

  app.get('/v1/projects/:projectId/integrations', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectConnectors.listProjectConnectorsForUser(
          user,
          c.req.param('projectId') ?? '',
        ),
      ),
    ),
  );

  app.put('/v1/projects/:projectId/integrations/:kind', async (c) =>
    sessionRoute(c, services, async (user) => {
      const kind = projectConnectorKindParam(c.req.param('kind') ?? '');
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      if (payload.enabled !== undefined && typeof payload.enabled !== 'boolean') {
        return jsonErrorResponse(
          400,
          'INVALID_CONNECTOR_ENABLED',
          'When provided, "enabled" must be a boolean.',
        );
      }
      return c.json(
        await services.projectConnectors.updateProjectConnectorForUser(
          user,
          c.req.param('projectId') ?? '',
          {
            kind,
            ...(typeof payload.enabled === 'boolean' ? { enabled: payload.enabled } : {}),
            ...(payload.config === undefined
              ? {}
              : { config: projectConnectorConfig(kind, payload.config) }),
            ...(payload.secret === undefined
              ? {}
              : { secret: projectConnectorSecret(payload.secret) }),
          },
        ),
      );
    }),
  );

  app.delete('/v1/projects/:projectId/integrations/:kind', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectConnectors.deleteProjectConnectorForUser(
          user,
          c.req.param('projectId') ?? '',
          { kind: projectConnectorKindParam(c.req.param('kind') ?? '') },
        ),
      ),
    ),
  );

  app.patch('/v1/projects/:projectId/integrations/:kind', async (c) =>
    sessionRoute(c, services, async (user) => {
      const kind = projectConnectorKindParam(c.req.param('kind') ?? '');
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      if (typeof payload.enabled !== 'boolean') {
        return jsonErrorResponse(
          400,
          'INVALID_CONNECTOR_ENABLED',
          'Request body must include a boolean "enabled" value.',
        );
      }
      const record = await services.projectConnectors.setProjectConnectorEnabledForUser(
        user,
        c.req.param('projectId') ?? '',
        { kind, enabled: payload.enabled },
      );
      if (!record) {
        return jsonErrorResponse(404, 'CONNECTOR_NOT_FOUND', 'Connector is not connected.');
      }
      return c.json(record);
    }),
  );

  app.get('/v1/projects/:projectId/integrations/:kind/authorize', async (c) =>
    sessionRoute(c, services, async (user) => {
      const projectId = c.req.param('projectId') ?? '';
      const kind = projectConnectorKindParam(c.req.param('kind') ?? '');
      assertProjectPermission(user, projectId, 'project:update');
      if (!services.connectorAuthorization.supports(kind)) {
        return c.redirect(
          workbenchUiUrl(services.env, connectorAuthRedirectPath(projectId, kind, 'unavailable')),
        );
      }
      const origin = new URL(c.req.url).origin;
      const redirectUri = connectorCallbackUri(origin, kind);
      const state = await encodeConnectorState(
        services.connectorStateSecret,
        user.id,
        projectId,
        kind,
      );
      const url = services.connectorAuthorization.authorizeUrl({ kind, state, redirectUri });
      if (!url) {
        return c.redirect(
          workbenchUiUrl(services.env, connectorAuthRedirectPath(projectId, kind, 'unconfigured')),
        );
      }
      return c.redirect(url);
    }),
  );

  app.get('/v1/integrations/:kind/callback', async (c) => connectorOAuthCallback(c, services));

  return app;
}
