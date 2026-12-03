import { Hono } from 'hono';
import type { ProjectApiKeyService } from './service.js';
import type { SessionRouteServices } from '../session/route-options.js';
import { sessionRoute } from '../session/session-route.js';
import { readJsonObject, inputObject, nullableStringField } from '../session/request-parsing.js';
import {
  createApiKeyUsagePolicyInput,
  createProjectApiKeyInput,
  updateApiKeyUsagePolicyInput,
} from './inputs.js';

export interface ProjectApiKeyRouteServices extends SessionRouteServices {
  projectApiKeys: ProjectApiKeyService;
}

export function createProjectApiKeyRoutes(services: ProjectApiKeyRouteServices): Hono {
  const app = new Hono();

  app.get('/v1/projects/:projectId/api-keys', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(await services.projectApiKeys.getViewForUser(user, c.req.param('projectId') ?? '')),
    ),
  );

  app.post('/v1/projects/:projectId/api-keys', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.projectApiKeys.createForUser(
          user,
          c.req.param('projectId') ?? '',
          createProjectApiKeyInput(inputObject(body)),
        ),
        201,
      );
    }),
  );

  app.patch('/v1/projects/:projectId/api-keys/:keyId', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.projectApiKeys.renameForUser(user, c.req.param('projectId') ?? '', {
          keyId: c.req.param('keyId') ?? '',
          name: nullableStringField(inputObject(body), 'name'),
        }),
      );
    }),
  );

  app.delete('/v1/projects/:projectId/api-keys/:keyId', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectApiKeys.revokeForUser(
          user,
          c.req.param('projectId') ?? '',
          c.req.param('keyId') ?? '',
        ),
      ),
    ),
  );

  app.post('/v1/projects/:projectId/api-keys/:keyId/usage-policies', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.projectApiKeys.createUsagePolicyForUser(
          user,
          c.req.param('projectId') ?? '',
          createApiKeyUsagePolicyInput(inputObject(body), c.req.param('keyId') ?? ''),
        ),
        201,
      );
    }),
  );

  app.patch('/v1/projects/:projectId/api-keys/:keyId/usage-policies/:policyId', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.projectApiKeys.updateUsagePolicyForUser(
          user,
          c.req.param('projectId') ?? '',
          updateApiKeyUsagePolicyInput(
            inputObject(body),
            c.req.param('keyId') ?? '',
            c.req.param('policyId') ?? '',
          ),
        ),
      );
    }),
  );

  app.delete('/v1/projects/:projectId/api-keys/:keyId/usage-policies/:policyId', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectApiKeys.deleteUsagePolicyForUser(
          user,
          c.req.param('projectId') ?? '',
          {
            keyId: c.req.param('keyId') ?? '',
            policyId: c.req.param('policyId') ?? '',
          },
        ),
      ),
    ),
  );

  return app;
}
