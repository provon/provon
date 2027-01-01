import { Hono } from 'hono';
import { AGENT_CATALOG } from '@provon/agent-catalog';
import type { AuthResolver } from '@provon/auth/resolver';
import type { SessionUser } from '@provon/tenancy/session-user';
import type { ProjectApiKeyService } from './service.js';
import type { SessionRouteServices } from '../session/route-options.js';
import { sessionRoute } from '../session/session-route.js';
import { assertProjectOrganizationId } from '../auth/session-authorization.js';
import {
  isResponse,
  requireApiKeyCapability,
  resolveOrganizationApiKey,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { readJsonObject, inputObject, nullableStringField } from '../session/request-parsing.js';
import {
  createApiKeyUsagePolicyInput,
  createProjectApiKeyInput,
  updateApiKeyUsagePolicyInput,
} from './inputs.js';

export interface ProjectApiKeyRouteServices extends SessionRouteServices {
  projectApiKeys: ProjectApiKeyService;
}

/**
 * API keys are organization-owned: organization routes manage the library, and
 * project-qualified routes operate on the organization owning the project (the
 * CLI's project-scoped entry point).
 */
export function createProjectApiKeyRoutes(
  services: ProjectApiKeyRouteServices,
  authResolver: AuthResolver,
): Hono {
  const app = new Hono();

  function projectOrganization(user: SessionUser, projectId: string): string {
    return assertProjectOrganizationId(user, projectId);
  }

  app.get('/v1/organizations/:organizationId/agent-devices', (c) =>
    sessionRoute(c, services, async (user) =>
      c.json({
        devices: await services.projectApiKeys.listDeviceAgentConnectionsForUser(
          user,
          c.req.param('organizationId'),
        ),
      }),
    ),
  );

  // Device disconnect is coordinated with task runners in the task route module.

  app.put('/v1/agent-connections', async (c) => {
    const context = await resolveOrganizationApiKey(authResolver, c.req.raw);
    if (isResponse(context)) return context;
    if (context.actor.apiKeyScope.type !== 'organization') {
      return jsonErrorResponse(403, 'FORBIDDEN', 'An organization-scoped API key is required.');
    }
    const denied = requireApiKeyCapability(context, 'tasks:run');
    if (denied) return denied;

    const body = await readJsonObject(c);
    if (isResponse(body)) return body;
    const { device_id: id, deviceName: name, agents } = inputObject(body);
    const deviceId = typeof id === 'string' ? id.trim() : '';
    const deviceName = typeof name === 'string' ? name.trim() : '';
    const catalogIds = new Set<string>(AGENT_CATALOG.map(({ id }) => id));
    if (
      !deviceId ||
      deviceId.length > 128 ||
      !deviceName ||
      deviceName.length > 100 ||
      !Array.isArray(agents) ||
      agents.length > catalogIds.size ||
      agents.some((agent) => typeof agent !== 'string' || !catalogIds.has(agent))
    ) {
      return jsonErrorResponse(
        400,
        'INVALID_REQUEST',
        'Invalid device identity, name or agent list.',
      );
    }
    const updated = await services.projectApiKeys.replaceDeviceAgentConnections(
      context.organizationId,
      context.actor.apiKeyId,
      { deviceId, deviceName, agents: [...new Set<string>(agents)] },
    );
    return updated
      ? c.body(null, 204)
      : jsonErrorResponse(403, 'FORBIDDEN', 'API key is inactive.');
  });

  // Organization-scoped management routes (Workbench organization settings).
  app.get('/v1/organizations/:organizationId/api-keys', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectApiKeys.getViewForUser(user, c.req.param('organizationId') ?? ''),
      ),
    ),
  );

  app.post('/v1/organizations/:organizationId/api-keys', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.projectApiKeys.createForUser(
          user,
          c.req.param('organizationId') ?? '',
          createProjectApiKeyInput(inputObject(body)),
        ),
        201,
      );
    }),
  );

  app.patch('/v1/organizations/:organizationId/api-keys/:keyId', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.projectApiKeys.renameForUser(user, c.req.param('organizationId') ?? '', {
          keyId: c.req.param('keyId') ?? '',
          name: nullableStringField(inputObject(body), 'name'),
        }),
      );
    }),
  );

  app.delete('/v1/organizations/:organizationId/api-keys/:keyId', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectApiKeys.revokeForUser(
          user,
          c.req.param('organizationId') ?? '',
          c.req.param('keyId') ?? '',
        ),
      ),
    ),
  );

  app.post('/v1/organizations/:organizationId/api-keys/:keyId/usage-policies', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.projectApiKeys.createUsagePolicyForUser(
          user,
          c.req.param('organizationId') ?? '',
          createApiKeyUsagePolicyInput(inputObject(body), c.req.param('keyId') ?? ''),
        ),
        201,
      );
    }),
  );

  app.patch(
    '/v1/organizations/:organizationId/api-keys/:keyId/usage-policies/:policyId',
    async (c) =>
      sessionRoute(c, services, async (user) => {
        const body = await readJsonObject(c);
        if (body instanceof Response) return body;
        return c.json(
          await services.projectApiKeys.updateUsagePolicyForUser(
            user,
            c.req.param('organizationId') ?? '',
            updateApiKeyUsagePolicyInput(
              inputObject(body),
              c.req.param('keyId') ?? '',
              c.req.param('policyId') ?? '',
            ),
          ),
        );
      }),
  );

  app.delete(
    '/v1/organizations/:organizationId/api-keys/:keyId/usage-policies/:policyId',
    async (c) =>
      sessionRoute(c, services, async (user) =>
        c.json(
          await services.projectApiKeys.deleteUsagePolicyForUser(
            user,
            c.req.param('organizationId') ?? '',
            {
              keyId: c.req.param('keyId') ?? '',
              policyId: c.req.param('policyId') ?? '',
            },
          ),
        ),
      ),
  );

  // Project-qualified routes operate on the organization owning the project.
  app.get('/v1/projects/:projectId/api-keys', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectApiKeys.getViewForUser(
          user,
          projectOrganization(user, c.req.param('projectId') ?? ''),
        ),
      ),
    ),
  );

  app.post('/v1/projects/:projectId/api-keys', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.projectApiKeys.createForUser(
          user,
          projectOrganization(user, c.req.param('projectId') ?? ''),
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
        await services.projectApiKeys.renameForUser(
          user,
          projectOrganization(user, c.req.param('projectId') ?? ''),
          {
            keyId: c.req.param('keyId') ?? '',
            name: nullableStringField(inputObject(body), 'name'),
          },
        ),
      );
    }),
  );

  app.delete('/v1/projects/:projectId/api-keys/:keyId', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectApiKeys.revokeForUser(
          user,
          projectOrganization(user, c.req.param('projectId') ?? ''),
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
          projectOrganization(user, c.req.param('projectId') ?? ''),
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
          projectOrganization(user, c.req.param('projectId') ?? ''),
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
          projectOrganization(user, c.req.param('projectId') ?? ''),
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
