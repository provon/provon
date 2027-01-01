import { describe, expect, it, vi } from 'vitest';
import type { ProjectApiKeyStore } from '@provon/auth/credentials/project-api-key-store';
import type { ActorWorkspaceStore } from '@provon/tenancy/workspace-store';
import {
  allowAllOperationPolicy,
  OperationPolicyDeniedError,
  type OperationPolicy,
} from '../session/operation-policy.js';
import { WorkspaceSummaryService } from './service.js';

function fakeApiKeysStore(create = vi.fn()): ProjectApiKeyStore {
  return {
    list: vi.fn(),
    create,
    rename: vi.fn(),
    revoke: vi.fn(),
    listDeviceAgentConnections: vi.fn(),
    revokeAgentDevice: vi.fn(),
    replaceDeviceAgentConnections: vi.fn(),
  };
}

describe('WorkspaceSummaryService', () => {
  it('provides a personalized initial project placeholder', () => {
    const store = {} as ActorWorkspaceStore;
    const service = new WorkspaceSummaryService(store, fakeApiKeysStore());

    expect(
      service.getInitialWorkspaceDefaults({
        userId: 'user_1',
        email: 'ada@example.com',
        name: 'Ada',
      }),
    ).toEqual({
      organizationName: "Ada's workspace",
      organizationNamePlaceholder: "Ada's workspace",
      projectNamePlaceholder: "Ada's project",
    });
    expect(
      service.getInitialWorkspaceDefaults({
        userId: 'user_2',
        email: 'grace@example.com',
      }),
    ).toEqual({
      organizationName: "grace's workspace",
      organizationNamePlaceholder: "grace's workspace",
      projectNamePlaceholder: "grace's project",
    });
    expect(service.getInitialWorkspaceDefaults({ userId: 'user_3' })).toEqual({
      organizationName: 'My workspace',
      organizationNamePlaceholder: 'My workspace',
      projectNamePlaceholder: 'My project',
    });
  });

  it('creates a personalized project when onboarding is skipped', async () => {
    const createOrganization = vi.fn(async () => ({
      id: 'org_1',
      name: "Ada's workspace",
      kind: 'standard',
      role: 'OWNER' as const,
    }));
    const createProject = vi.fn(async () => ({
      id: 'project_1',
      organizationId: 'org_1',
      name: "Ada's project",
      description: 'Initial workspace project',
      activatedAt: null,
      role: 'OWNER' as const,
    }));
    const store = {
      listProjects: vi.fn(async () => []),
      listOrganizations: vi.fn(async () => []),
      createOrganization,
      createProject,
    } as unknown as ActorWorkspaceStore;
    const createApiKey = vi.fn(async () => ({
      id: 'apikey_1',
      organizationId: 'org_1',
      projectId: 'project_1',
      capabilities: [],
      maskedSecretKey: 'sk-***abcd',
      name: 'Default API key',
      createdByUserId: 'user_1',
      createdAt: 0,
      lastUsedAt: null,
      secretKey: 'sk-live-abcd',
    }));

    const result = await new WorkspaceSummaryService(
      store,
      fakeApiKeysStore(createApiKey),
    ).ensureInitialWorkspace({
      userId: 'user_1',
      email: 'ada@example.com',
      name: 'Ada',
    });

    expect(createOrganization).toHaveBeenCalledWith({
      actorUserId: 'user_1',
      name: "Ada's workspace",
    });
    expect(createProject).toHaveBeenCalledWith({
      actorUserId: 'user_1',
      organizationId: 'org_1',
      name: "Ada's project",
      description: 'Initial workspace project',
    });
    expect(createApiKey).toHaveBeenCalledWith({
      organizationId: 'org_1',
      scope: 'org',
      projectId: null,
      createdByUserId: 'user_1',
      name: 'Default API key',
    });
    expect(result).toEqual({
      organizationId: 'org_1',
      projectId: 'project_1',
      apiKey: await createApiKey.mock.results[0]!.value,
    });
  });

  it('uses explicit onboarding names when provisioning a new workspace', async () => {
    const createOrganization = vi.fn(async () => ({
      id: 'org_1',
      name: 'Acme',
      kind: 'standard',
      role: 'OWNER' as const,
    }));
    const createProject = vi.fn(async () => ({
      id: 'project_1',
      organizationId: 'org_1',
      name: 'Support agent',
      description: 'Initial workspace project',
      activatedAt: null,
      role: 'OWNER' as const,
    }));
    const store = {
      listProjects: vi.fn(async () => []),
      listOrganizations: vi.fn(async () => []),
      createOrganization,
      createProject,
    } as unknown as ActorWorkspaceStore;

    await new WorkspaceSummaryService(store, fakeApiKeysStore()).ensureInitialWorkspace({
      userId: 'user_1',
      email: 'ada@example.com',
      organizationName: '  Acme  ',
      projectName: '  Support agent  ',
    });

    expect(createOrganization).toHaveBeenCalledWith({
      actorUserId: 'user_1',
      name: 'Acme',
    });
    expect(createProject).toHaveBeenCalledWith({
      actorUserId: 'user_1',
      organizationId: 'org_1',
      name: 'Support agent',
      description: 'Initial workspace project',
    });
  });

  it('reuses the first accessible project without creating a workspace', async () => {
    const createOrganization = vi.fn();
    const createProject = vi.fn();
    const createApiKey = vi.fn();
    const store = {
      listProjects: vi.fn(async () => [
        {
          id: 'project_existing',
          organizationId: 'org_existing',
        },
      ]),
      listOrganizations: vi.fn(),
      createOrganization,
      createProject,
    } as unknown as ActorWorkspaceStore;

    await expect(
      new WorkspaceSummaryService(store, fakeApiKeysStore(createApiKey)).ensureInitialWorkspace({
        userId: 'user_1',
      }),
    ).resolves.toEqual({
      organizationId: 'org_existing',
      projectId: 'project_existing',
    });
    expect(createOrganization).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
    expect(createApiKey).not.toHaveBeenCalled();
  });

  it('admits every create action when no policy is injected (community default)', async () => {
    const createProject = vi.fn(async () => ({
      id: 'project_1',
      organizationId: 'org_1',
      name: 'Project',
      description: 'Initial workspace project',
      activatedAt: null,
      role: 'OWNER' as const,
    }));
    const store = {
      listProjects: vi.fn(async () => []),
      listOrganizations: vi.fn(async () => []),
      createOrganization: vi.fn(async () => ({
        id: 'org_1',
        name: 'Workspace',
        kind: 'standard',
        role: 'OWNER' as const,
      })),
      createProject,
    } as unknown as ActorWorkspaceStore;

    await new WorkspaceSummaryService(store, fakeApiKeysStore()).ensureInitialWorkspace({
      userId: 'user_1',
    });
    expect(createProject).toHaveBeenCalledOnce();
  });

  it('fires organization and project lifecycle hooks once after a new initial workspace is created', async () => {
    const onOrganizationCreated = vi.fn();
    const onProjectCreated = vi.fn();
    const store = {
      listProjects: vi.fn(async () => []),
      listOrganizations: vi.fn(async () => []),
      createOrganization: vi.fn(async () => ({
        id: 'org_1',
        name: 'Workspace',
        kind: 'standard',
        role: 'OWNER' as const,
      })),
      createProject: vi.fn(async () => ({
        id: 'project_1',
        organizationId: 'org_1',
        name: 'Project',
        description: 'Initial workspace project',
        activatedAt: null,
        role: 'OWNER' as const,
      })),
    } as unknown as ActorWorkspaceStore;

    await new WorkspaceSummaryService(store, fakeApiKeysStore(), undefined, {
      onOrganizationCreated,
      onProjectCreated,
    }).ensureInitialWorkspace({ userId: 'user_1' });

    expect(onOrganizationCreated).toHaveBeenCalledWith({
      organizationId: 'org_1',
      actorUserId: 'user_1',
    });
    expect(onProjectCreated).toHaveBeenCalledWith({
      organizationId: 'org_1',
      projectId: 'project_1',
      actorUserId: 'user_1',
    });
  });

  it('swallows lifecycle hook failures so a committed public workspace still converges', async () => {
    const store = {
      listProjects: vi.fn(async () => []),
      listOrganizations: vi.fn(async () => []),
      createOrganization: vi.fn(async () => ({
        id: 'org_1',
        name: 'Workspace',
        kind: 'standard',
        role: 'OWNER' as const,
      })),
      createProject: vi.fn(async () => ({
        id: 'project_1',
        organizationId: 'org_1',
        name: 'Project',
        description: 'Initial workspace project',
        activatedAt: null,
        role: 'OWNER' as const,
      })),
    } as unknown as ActorWorkspaceStore;

    await expect(
      new WorkspaceSummaryService(store, fakeApiKeysStore(), undefined, {
        async onOrganizationCreated() {
          throw new Error('transient commercial bootstrap failure');
        },
      }).ensureInitialWorkspace({ userId: 'user_1' }),
    ).resolves.toMatchObject({ organizationId: 'org_1', projectId: 'project_1' });
  });

  it('does not fire lifecycle hooks on an idempotent initialization retry that reuses an existing project', async () => {
    const onOrganizationCreated = vi.fn();
    const onProjectCreated = vi.fn();
    const store = {
      listProjects: vi.fn(async () => [{ id: 'project_existing', organizationId: 'org_existing' }]),
      listOrganizations: vi.fn(),
      createOrganization: vi.fn(),
      createProject: vi.fn(),
    } as unknown as ActorWorkspaceStore;

    await new WorkspaceSummaryService(store, fakeApiKeysStore(), undefined, {
      onOrganizationCreated,
      onProjectCreated,
    }).ensureInitialWorkspace({ userId: 'user_1' });

    expect(onOrganizationCreated).not.toHaveBeenCalled();
    expect(onProjectCreated).not.toHaveBeenCalled();
  });

  it('forwards a denying injected policy without commercial fields in the public seam', async () => {
    const policy: OperationPolicy = {
      async assertCreateProject({ organizationId }) {
        throw new OperationPolicyDeniedError(`project limit reached for ${organizationId}`, 1);
      },
      async assertCreateOrganization() {},
    };
    const store = {
      listProjects: vi.fn(async () => []),
      listOrganizations: vi.fn(async () => []),
      createOrganization: vi.fn(async () => ({
        id: 'org_1',
        name: 'Workspace',
        kind: 'standard',
        role: 'OWNER' as const,
      })),
      createProject: vi.fn(),
    } as unknown as ActorWorkspaceStore;

    await expect(
      new WorkspaceSummaryService(store, fakeApiKeysStore(), policy).ensureInitialWorkspace({
        userId: 'user_1',
      }),
    ).rejects.toBeInstanceOf(OperationPolicyDeniedError);
    expect(allowAllOperationPolicy).toBeDefined();
  });
});
