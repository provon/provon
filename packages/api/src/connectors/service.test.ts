import { describe, expect, it, vi } from 'vitest';
import { decryptConnectorSecret } from './secrets.js';
import type {
  ProjectConnectorRecord,
  ProjectConnectorCredential,
  ProjectConnectorUpsertInput,
  ProjectConnectorsStore,
} from '@provon/meta-store/connectors/types';
import type { SessionUser } from '@provon/tenancy/session-user';
import { ProjectConnectorsService } from './service.js';

const authSecret = 'test-auth-secret';
const projectId = 'project_1';

const owner: SessionUser = {
  id: 'user_1',
  email: 'owner@example.com',
  canCreateOrganizations: true,
  organizations: [
    {
      id: 'org_1',
      slug: 'org-1',
      name: 'Org 1',
      kind: 'standard',
      role: 'OWNER',
      projects: [
        {
          id: projectId,
          slug: 'project-1',
          name: 'Project 1',
          role: 'OWNER',
          activatedAt: null,
        },
      ],
    },
  ],
};

describe('ProjectConnectorsService', () => {
  it('rotates a secret without replacing config or enabled state', async () => {
    const existing: ProjectConnectorCredential = {
      projectId,
      kind: 'github',
      enabled: false,
      config: { accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' },
      encryptedSecret: 'old-encrypted-secret',
    };
    const upsert = vi.fn(async (input: ProjectConnectorUpsertInput) => ({
      ...input,
      status: 'configured' as const,
      hasSecret: Boolean(input.encryptedSecret),
      lastSyncAt: null,
      lastError: null,
      createdAt: 1,
      updatedAt: 1,
    }));
    const store = projectConnectorsStore({ existing, upsert });
    const service = new ProjectConnectorsService({
      projectConnectorsStore: store,
      credentialSecretKey: authSecret,
    });

    await service.updateProjectConnectorForUser(owner, projectId, {
      kind: 'github',
      secret: 'rotated-token',
    });

    expect(upsert).toHaveBeenCalledOnce();
    const saved = upsert.mock.calls[0]![0];
    expect(saved).toMatchObject({
      projectId,
      kind: 'github',
      enabled: false,
      config: existing.config,
    });
    await expect(
      decryptConnectorSecret({
        authSecret,
        projectId,
        kind: 'github',
        encryptedSecret: saved.encryptedSecret!,
      }),
    ).resolves.toBe('rotated-token');
  });

  it('keeps vendor filtering at the API boundary and preserves metadata', async () => {
    const store = projectConnectorsStore({ existing: null });
    const record = {
      projectId,
      kind: 'github',
      enabled: false,
      status: 'error' as const,
      config: {},
      hasSecret: true,
      lastSyncAt: 3,
      lastError: 'expired',
      createdAt: 1,
      updatedAt: 2,
    };
    store.list = vi.fn(async () => [record, { ...record, kind: 'future-crm' }]);
    const service = new ProjectConnectorsService({
      projectConnectorsStore: store,
      credentialSecretKey: authSecret,
    });
    expect(await service.listProjectConnectorsForUser(owner, projectId)).toMatchObject([
      { ...record, config: { accountName: '', defaultOwner: '', defaultRepo: '' } },
    ]);
  });
  it('treats explicit null as removal and omission as unchanged', async () => {
    const existing = {
      projectId,
      kind: 'github',
      enabled: true,
      config: {},
      encryptedSecret: 'old',
    };
    const upsert = vi.fn(async (input: ProjectConnectorUpsertInput) => ({
      ...input,
      status: 'configured' as const,
      hasSecret: Boolean(input.encryptedSecret),
      lastSyncAt: null,
      lastError: null,
      createdAt: 1,
      updatedAt: 1,
    }));
    const service = new ProjectConnectorsService({
      projectConnectorsStore: projectConnectorsStore({ existing, upsert }),
      credentialSecretKey: authSecret,
    });
    await service.updateProjectConnectorForUser(owner, projectId, { kind: 'github', secret: null });
    expect(upsert.mock.calls[0]![0].encryptedSecret).toBeNull();
    await service.updateProjectConnectorForUser(owner, projectId, {
      kind: 'github',
      enabled: false,
    });
    expect(upsert.mock.calls[1]![0].encryptedSecret).toBeUndefined();
  });

  it('requires config when creating a connector for the first time', async () => {
    const store = projectConnectorsStore({ existing: null });
    const service = new ProjectConnectorsService({
      projectConnectorsStore: store,
      credentialSecretKey: authSecret,
    });

    await expect(
      service.updateProjectConnectorForUser(owner, projectId, {
        kind: 'github',
        secret: 'token',
      }),
    ).rejects.toThrow('connector config is required for initial setup');
  });
});

function projectConnectorsStore(input: {
  existing: ProjectConnectorCredential | null;
  upsert?: (value: ProjectConnectorUpsertInput) => Promise<ProjectConnectorRecord>;
}): ProjectConnectorsStore {
  return {
    list: vi.fn(async () => []),
    upsert: input.upsert ?? vi.fn(),
    setEnabled: vi.fn(async () => null),
    delete: vi.fn(async () => undefined),
    getCredential: vi.fn(async () => input.existing),
    compareAndSwapSecret: vi.fn(async () => false),
  };
}
