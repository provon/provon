import { Hono } from 'hono';
import type { SessionRouteServices } from '../session/route-options.js';
import type { ProjectConnectorAuthorizationService } from '../connectors/authorization-service.js';
import type { GitHubRepositoryService } from './repositories.js';
import { sessionRoute } from '../session/session-route.js';
import { assertProjectPermission } from '../auth/session-authorization.js';

export interface GitHubRouteServices extends SessionRouteServices {
  github: GitHubRepositoryService;
  connectorAuthorization: ProjectConnectorAuthorizationService;
}

export function createGitHubRoutes(services: GitHubRouteServices): Hono {
  const app = new Hono();
  app.get('/v1/projects/:projectId/integrations/github', async (c) =>
    sessionRoute(c, services, async (user) => {
      const projectId = c.req.param('projectId') ?? '';
      assertProjectPermission(user, projectId, 'project:read');
      return c.json({
        configured: services.connectorAuthorization.isConfigured('github'),
        connected: await services.github.isConnected(projectId),
      });
    }),
  );

  app.get('/v1/projects/:projectId/integrations/github/repositories', async (c) =>
    sessionRoute(c, services, async (user) => {
      const projectId = c.req.param('projectId') ?? '';
      assertProjectPermission(user, projectId, 'project:read');
      return c.json({ repositories: await services.github.listRepositories(projectId) });
    }),
  );

  return app;
}
