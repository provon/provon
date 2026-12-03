import { describe, expect, it, vi } from 'vitest';
import { createMcpManagementService } from './service.js';
import type { McpStores } from '../mcp-stores.js';

const ORG = 'org_1';
const PROJECT = 'project_1';
const SERVER = 'srv_1';
const CRED = 'cred_1';
const ACTOR = { kind: 'user' as const, ref: 'user_42' };

function buildStores() {
  const serverStore = {
    createCredential: vi.fn(async () => ({
      id: CRED,
      serverId: SERVER,
      label: 'prod',
      kind: 'static_secret',
      authMethod: 'authorization_bearer',
      role: 'backup',
      enabled: true,
      lastVerifiedAt: null,
      createdAt: 1,
    })),
    pauseCredential: vi.fn(async () => {}),
    resumeCredential: vi.fn(async () => {}),
    revokeCredential: vi.fn(async () => {}),
    promoteCredentialAsPrimary: vi.fn(async () => ({
      id: CRED,
      serverId: SERVER,
      label: 'prod',
      kind: 'static_secret',
      authMethod: 'authorization_bearer',
      role: 'primary',
      enabled: true,
      lastVerifiedAt: null,
      createdAt: 1,
    })),
    recordCredentialTestSuccess: vi.fn(async () => ({})),
    recordCredentialTestFailure: vi.fn(async () => ({})),
  };
  return {
    serverStore: serverStore as unknown as McpStores['serverStore'],
    // The audit append now lives inside the atomic store methods; the service
    // must never call a separate audit store itself.
    credentialAuditStore: { append: vi.fn(async () => ({})) },
  } as unknown as McpStores & { serverStore: typeof serverStore };
}

function serviceWith(stores: McpStores) {
  return createMcpManagementService({
    stores,
    projectOrganizations: { resolveOrganizationId: async () => ORG },
  });
}

describe('credential lifecycle atomic store contract', () => {
  it('createCredential passes the actor into the store and never appends its own audit', async () => {
    const stores = buildStores();
    await serviceWith(stores).createCredential(
      PROJECT,
      SERVER,
      { label: 'prod', secret: 's', authMethod: 'authorization_bearer' },
      ACTOR,
    );
    expect(stores.serverStore.createCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG,
        projectId: PROJECT,
        serverId: SERVER,
        label: 'prod',
        authMethod: 'authorization_bearer',
        actor: ACTOR,
      }),
    );
    expect(stores.credentialAuditStore.append).not.toHaveBeenCalled();
  });

  it('a failing lifecycle store method propagates (the store owns the atomic write+audit)', async () => {
    const stores = buildStores();
    stores.serverStore.createCredential = vi.fn(async () => {
      throw new Error('credential db down');
    });
    await expect(
      serviceWith(stores).createCredential(
        PROJECT,
        SERVER,
        { label: 'prod', secret: 's', authMethod: 'authorization_bearer' },
        ACTOR,
      ),
    ).rejects.toThrow('credential db down');
  });

  it('pause/resume/revoke/promote each forward the actor into the store', async () => {
    const stores = buildStores();
    const service = serviceWith(stores);
    await service.pauseCredential(PROJECT, SERVER, CRED, ACTOR);
    await service.resumeCredential(PROJECT, SERVER, CRED, ACTOR);
    await service.revokeCredential(PROJECT, SERVER, CRED, ACTOR);
    await service.promoteCredentialAsPrimary(PROJECT, SERVER, CRED, ACTOR);
    for (const method of [
      stores.serverStore.pauseCredential,
      stores.serverStore.resumeCredential,
      stores.serverStore.revokeCredential,
      stores.serverStore.promoteCredentialAsPrimary,
    ]) {
      expect(method).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: ORG,
          projectId: PROJECT,
          serverId: SERVER,
          credentialId: CRED,
          actor: ACTOR,
        }),
      );
    }
    expect(stores.credentialAuditStore.append).not.toHaveBeenCalled();
  });
});

describe('testCredential verification marking', () => {
  function buildTestStores() {
    const serverStore = {
      getServer: vi.fn(async () => ({
        organizationId: ORG,
        projectId: PROJECT,
        id: SERVER,
        displayName: 's',
        sourceKind: 'mcp',
        baseUrl: 'https://upstream.test/mcp',
        enabled: true,
        connectionStatus: 'reachable',
        openapiSpec: null,
      })),
      getCredential: vi.fn(async () => ({ id: CRED })),
      unsealCredential: vi.fn(async () => ({
        secret: 'candidate-secret',
        authMethod: 'authorization_bearer',
        credentialId: CRED,
        secretVersion: 1,
      })),
      recordCredentialTestSuccess: vi.fn(async () => ({})),
      recordCredentialTestFailure: vi.fn(async () => ({})),
    };
    return {
      serverStore: serverStore as unknown as McpStores['serverStore'],
      credentialAuditStore: { append: vi.fn(async () => ({})) },
    } as unknown as McpStores & { serverStore: typeof serverStore };
  }

  function serviceWithPool(stores: McpStores, listTools: (secret: string) => Promise<unknown>) {
    return createMcpManagementService({
      stores,
      projectOrganizations: { resolveOrganizationId: async () => ORG },
      connectionPool: {
        listTools: listTools as never,
      } as never,
    });
  }

  it('records test success (with actor) when the isolation probe succeeds', async () => {
    const stores = buildTestStores();
    const service = serviceWithPool(stores, async () => []);
    const result = await service.testCredential(PROJECT, SERVER, CRED, ACTOR);
    expect(result.ok).toBe(true);
    expect(stores.serverStore.recordCredentialTestSuccess).toHaveBeenCalledWith({
      organizationId: ORG,
      projectId: PROJECT,
      serverId: SERVER,
      credentialId: CRED,
      actor: ACTOR,
    });
    expect(stores.serverStore.recordCredentialTestFailure).not.toHaveBeenCalled();
  });

  it('records test failure (with actor) when the isolation probe fails', async () => {
    const stores = buildTestStores();
    const service = serviceWithPool(stores, async () => {
      throw Object.assign(new Error('401'), { status: 401 });
    });
    const result = await service.testCredential(PROJECT, SERVER, CRED, ACTOR);
    expect(result.ok).toBe(false);
    expect(stores.serverStore.recordCredentialTestFailure).toHaveBeenCalledWith({
      organizationId: ORG,
      projectId: PROJECT,
      serverId: SERVER,
      credentialId: CRED,
      actor: ACTOR,
    });
    expect(stores.serverStore.recordCredentialTestSuccess).not.toHaveBeenCalled();
  });
});
