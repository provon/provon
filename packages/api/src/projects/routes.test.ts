import { describe, expect, it, vi } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import type { SessionUser } from '@provon/tenancy/session-user';
import { createProjectRoutes } from './routes.js';

const ORG_ID = 'org_1';

function sessionUser(): SessionUser {
  return {
    id: 'user_1',
    email: 'ada@example.com',
    canCreateOrganizations: true,
    organizations: [
      {
        id: ORG_ID,
        slug: 'acme',
        name: 'Acme',
        kind: 'standard',
        role: 'OWNER',
        projects: [],
      } as never,
    ],
  };
}

function createApp(createDefaultKeyForNewOrganization = vi.fn(async () => null)) {
  const createProject = vi.fn(async (input: { organizationId: string; name: string }) => ({
    id: 'project_new',
    slug: 'new-project',
    organizationId: input.organizationId,
    name: input.name,
    description: '',
    activatedAt: null,
    role: 'OWNER' as const,
  }));
  const app = createProjectRoutes({
    authResolver: new SingleTenantAuthResolver({
      organizationId: ORG_ID,
      projectId: 'project_1',
    }),
    store: { createProject } as never,
    sessionServices: {
      sessionUserResolver: { resolve: vi.fn(async () => sessionUser()) },
      projectApiKeys: { createDefaultKeyForNewOrganization },
    } as never,
  });
  return { app, createProject, createDefaultKeyForNewOrganization };
}

function postProject(app: ReturnType<typeof createApp>['app'], body: unknown) {
  return app.request('/v1/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /v1/projects', () => {
  it('returns the project with its first API key when the caller asks for one', async () => {
    const createDefaultKeyForNewOrganization = vi.fn(async () => ({
      id: 'key_1',
      name: 'Default API key',
      secretKey: 'sk_provon_test',
    }));
    const { app } = createApp(createDefaultKeyForNewOrganization as never);

    const response = await postProject(app, {
      organizationId: ORG_ID,
      name: 'New project',
      createDefaultApiKey: true,
    });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      id: 'project_new',
      slug: 'new-project',
      apiKey: { id: 'key_1', name: 'Default API key', secretKey: 'sk_provon_test' },
    });
    expect(createDefaultKeyForNewOrganization).toHaveBeenCalledWith({
      organizationId: ORG_ID,
      createdByUserId: 'user_1',
    });
  });

  it('does not create a key when the caller omits the option', async () => {
    const { app, createDefaultKeyForNewOrganization } = createApp();

    const response = await postProject(app, { organizationId: ORG_ID, name: 'New project' });

    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty('apiKey');
    expect(createDefaultKeyForNewOrganization).not.toHaveBeenCalled();
  });

  it('keeps the created project when issuing its first key fails', async () => {
    const createDefaultKeyForNewOrganization = vi.fn(async () => {
      throw new Error('key store unavailable');
    });
    const { app } = createApp(createDefaultKeyForNewOrganization as never);

    const response = await postProject(app, {
      organizationId: ORG_ID,
      name: 'New project',
      createDefaultApiKey: true,
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ id: 'project_new', slug: 'new-project' });
    expect(body).not.toHaveProperty('apiKey');
  });
});
