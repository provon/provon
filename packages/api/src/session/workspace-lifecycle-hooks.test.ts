import { describe, expect, it, vi } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import type { SessionUser } from '@provon/tenancy/session-user';
import { createWorkspaceRoutes } from '../deployments/routes/workspace.js';
import type { WorkspaceSessionRouteServices } from '../deployments/routes/workspace.js';
import type { OperationPolicy } from './operation-policy.js';

const TEST_ORGANIZATION_ID = 'org_1';
const TEST_PROJECT_ID = 'proj_1';

function sessionServices(user: SessionUser): WorkspaceSessionRouteServices {
  return {
    sessionUserResolver: { resolve: vi.fn(async () => user) },
  } as unknown as WorkspaceSessionRouteServices;
}

describe('neutral workspace lifecycle hooks on create entrypoints', () => {
  it('notifies after a session organization is created and tolerates a transient hook failure', async () => {
    const user: SessionUser = {
      id: 'user_1',
      email: 'owner@example.test',
      canCreateOrganizations: true,
      organizations: [],
    };
    const onOrganizationCreated = vi.fn(async () => undefined);
    const store = {
      createOrganization: vi.fn(async (input: { actorUserId: string; name: string }) => ({
        id: 'org_new',
        name: input.name,
        kind: 'standard',
        role: 'OWNER' as const,
      })),
    };
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: store as never,
      sessionServices: sessionServices(user),
      workspaceLifecycleHooks: { onOrganizationCreated },
    });

    const response = await app.request('/v1/organizations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Acme' }),
    });

    expect(response.status).toBe(201);
    expect(onOrganizationCreated).toHaveBeenCalledWith({
      organizationId: 'org_new',
      actorUserId: 'user_1',
      sponsorOrganizationId: '',
    });
  });

  it('still returns 201 when the post-create organization hook rejects transiently', async () => {
    const user: SessionUser = {
      id: 'user_1',
      email: 'owner@example.test',
      canCreateOrganizations: true,
      organizations: [],
    };
    const store = {
      createOrganization: vi.fn(async () => ({
        id: 'org_new',
        name: 'Acme',
        kind: 'standard',
        role: 'OWNER' as const,
      })),
    };
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: store as never,
      sessionServices: sessionServices(user),
      workspaceLifecycleHooks: {
        async onOrganizationCreated() {
          throw new Error('transient commercial write failure');
        },
      },
    });

    const response = await app.request('/v1/organizations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Acme' }),
    });

    expect(response.status).toBe(201);
  });

  it('feeds the authoritative catalog project count to the policy and notifies after project creation', async () => {
    const user: SessionUser = {
      id: 'user_1',
      email: 'owner@example.test',
      canCreateOrganizations: true,
      organizations: [
        {
          id: 'org_1',
          slug: 'org-1',
          name: 'Org',
          kind: 'standard',
          role: 'OWNER',
          // Stale session snapshot shows one project; the system catalog below
          // reports the authoritative three active rows.
          projects: [
            { id: 'snap_1', slug: 'snap-1', name: 'Snap', role: 'OWNER', activatedAt: null },
          ],
        },
      ],
    };
    const policySubjects: Array<{ projectCount?: number }> = [];
    const policy: OperationPolicy = {
      async assertCreateOrganization() {},
      async assertCreateProject(input) {
        policySubjects.push(input.subject);
      },
    };
    const onProjectCreated = vi.fn(async () => undefined);
    const store = {
      createProject: vi.fn(async (input: { organizationId: string; name: string }) => ({
        id: 'proj_new',
        organizationId: input.organizationId,
        name: input.name,
        description: '',
        activatedAt: null,
        role: 'OWNER' as const,
      })),
    };
    const catalog = {
      listProjects: vi.fn(async () => [{ id: 'real_1' }, { id: 'real_2' }, { id: 'real_3' }]),
    };
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: store as never,
      catalog: catalog as never,
      sessionServices: sessionServices(user),
      operationPolicy: policy,
      workspaceLifecycleHooks: { onProjectCreated },
    });

    const response = await app.request('/v1/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId: 'org_1', name: 'New project' }),
    });

    expect(response.status).toBe(201);
    expect(policySubjects[0]?.projectCount).toBe(3);
    expect(onProjectCreated).toHaveBeenCalledWith({
      organizationId: 'org_1',
      projectId: 'proj_new',
      actorUserId: 'user_1',
    });
  });

  it('keeps the community default working with no injected policy or hooks', async () => {
    const user: SessionUser = {
      id: 'user_1',
      email: 'owner@example.test',
      canCreateOrganizations: true,
      organizations: [],
    };
    const store = {
      createOrganization: vi.fn(async () => ({
        id: 'org_default',
        name: 'Community',
        kind: 'standard',
        role: 'OWNER' as const,
      })),
    };
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: store as never,
      sessionServices: sessionServices(user),
    });

    const response = await app.request('/v1/organizations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Community' }),
    });

    expect(response.status).toBe(201);
  });
});
