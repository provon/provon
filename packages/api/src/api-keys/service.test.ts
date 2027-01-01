import { describe, expect, it, vi } from 'vitest';
import type {
  ProjectApiKeyStore,
  ProjectApiKeyWithCreator,
} from '@provon/auth/credentials/project-api-key-store';
import type { GatewayUsageLimitStore, GatewayUsagePolicy } from '@provon/gateway/usage/limits';
import type { SessionUser } from '@provon/tenancy/session-user';
import { ProjectApiKeyService } from './service.js';
import { createProjectApiKeyRoutes } from './routes.js';
import { UnauthorizedError, type AuthResolver } from '@provon/auth/resolver';

describe('ProjectApiKeyService read model', () => {
  it('loads all keys and policies once, then resolves usage from the loaded policies', async () => {
    const keys = [apiKey('key_1'), apiKey('key_2')];
    const policies = [policy('policy_1', 'key_1'), policy('policy_2', 'key_2')];
    const projectApiKeyStore = projectApiKeyStoreWith(keys);
    const usageStore = usageStoreWith(policies);
    const service = new ProjectApiKeyService({
      apiKeyStore: projectApiKeyStore,
      usageLimitStore: usageStore,
    });

    const view = await service.getViewForUser(sessionUser(), 'org_1');

    expect(projectApiKeyStore.list).toHaveBeenCalledOnce();
    expect(usageStore.listPolicies).toHaveBeenCalledOnce();
    expect(usageStore.listPolicyUsage).toHaveBeenCalledOnce();
    expect(usageStore.listPolicyUsage).toHaveBeenCalledWith({
      policies,
      nowMs: expect.any(Number),
    });
    expect(view.organization).toEqual({
      id: 'org_1',
      name: 'Organization',
      role: 'OWNER',
    });
    expect(view.apiKeys.map((key) => key.usagePolicies.map((limit) => limit.policy.id))).toEqual([
      ['policy_1'],
      ['policy_2'],
    ]);
  });

  it('does not contact runtime usage state when the project has no policies', async () => {
    const projectApiKeyStore = projectApiKeyStoreWith([apiKey('key_1')]);
    const usageStore = usageStoreWith([]);
    const service = new ProjectApiKeyService({
      apiKeyStore: projectApiKeyStore,
      usageLimitStore: usageStore,
    });

    const view = await service.getViewForUser(sessionUser(), 'org_1');

    expect(usageStore.listPolicyUsage).not.toHaveBeenCalled();
    expect(view.apiKeys[0]?.usagePolicies).toEqual([]);
  });
});

describe('organization agent connections', () => {
  it('lists reported agents for organization members and rejects other organizations', async () => {
    const { app, store } = agentConnectionRoutes();
    const devices = [
      {
        id: 'key_1',
        deviceId: 'studio',
        deviceName: 'Studio',
        agents: ['codex'],
        lastUsedAt: 1_000,
      },
    ];
    vi.mocked(store.listDeviceAgentConnections).mockResolvedValue(devices);

    const response = await app.request('/v1/organizations/org_1/agent-devices');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ devices });
    expect((await app.request('/v1/organizations/org_2/agent-devices')).status).toBe(403);
    expect(store.listDeviceAgentConnections).toHaveBeenCalledExactlyOnceWith('org_1');
  });

  it('revokes the desktop connection and runner credentials for one device', async () => {
    const store = projectApiKeyStoreWith([]);
    const service = new ProjectApiKeyService({ apiKeyStore: store });
    vi.mocked(store.revokeAgentDevice).mockResolvedValue({ revokedKeyIds: ['desktop', 'runner'] });

    await expect(service.revokeAgentDevice('org_1', 'studio', ['runner'])).resolves.toEqual({
      revokedKeyIds: ['desktop', 'runner'],
    });
    expect(store.revokeAgentDevice).toHaveBeenCalledExactlyOnceWith({
      organizationId: 'org_1',
      deviceId: 'studio',
      runnerCredentialKeyIds: ['runner'],
    });
  });

  it('replaces only the authenticating key inventory and clears it with an empty list', async () => {
    const { app, store } = agentConnectionRoutes();
    vi.mocked(store.replaceDeviceAgentConnections).mockResolvedValue(true);
    const report = (token: string, agents: string[]) =>
      app.request('/v1/agent-connections', {
        method: 'PUT',
        headers: { authorization: token, 'content-type': 'application/json' },
        body: JSON.stringify({
          device_id: 'studio',
          deviceName: ' Studio ',
          agents,
          organizationId: 'org_2',
          keyId: 'other',
        }),
      });

    expect((await report('', ['codex'])).status).toBe(401);
    expect((await report('Bearer project', ['codex'])).status).toBe(403);
    expect((await report('Bearer device', ['unknown-agent'])).status).toBe(400);
    expect((await report('Bearer device', ['codex', 'codex'])).status).toBe(204);
    expect((await report('Bearer device', [])).status).toBe(204);
    expect(store.replaceDeviceAgentConnections).toHaveBeenCalledTimes(2);
    expect(store.replaceDeviceAgentConnections).toHaveBeenNthCalledWith(
      1,
      { organizationId: 'org_1', keyId: 'key_1' },
      { deviceId: 'studio', deviceName: 'Studio', agents: ['codex'] },
    );
    expect(store.replaceDeviceAgentConnections).toHaveBeenNthCalledWith(
      2,
      { organizationId: 'org_1', keyId: 'key_1' },
      null,
    );
  });
});

function agentConnectionRoutes(role: SessionUser['organizations'][number]['role'] = 'OWNER') {
  const store = projectApiKeyStoreWith([]);
  const auth: AuthResolver = {
    async resolve() {
      throw new UnauthorizedError();
    },
    async resolveOrganization(request) {
      const token = request.headers.get('authorization');
      if (token !== 'Bearer project' && token !== 'Bearer device') throw new UnauthorizedError();
      return {
        organizationId: 'org_1',
        actor: {
          type: 'api_key',
          apiKeyId: 'key_1',
          apiKeyCapabilities: ['tasks:run'],
          accessState: 'active',
          apiKeyScope:
            token === 'Bearer project'
              ? { type: 'project', orgId: 'org_1', projectId: 'project_1' }
              : { type: 'organization', orgId: 'org_1' },
        },
      };
    },
  };
  const app = createProjectApiKeyRoutes(
    {
      sessionUserResolver: { resolve: async () => sessionUser(role) },
      projectApiKeys: new ProjectApiKeyService({ apiKeyStore: store }),
    },
    auth,
  );
  return { app, store };
}

function projectApiKeyStoreWith(keys: ProjectApiKeyWithCreator[]): ProjectApiKeyStore {
  return {
    list: vi.fn(async () => keys),
    create: vi.fn(),
    rename: vi.fn(),
    revoke: vi.fn(),
    listDeviceAgentConnections: vi.fn(),
    revokeAgentDevice: vi.fn(),
    replaceDeviceAgentConnections: vi.fn(),
  };
}

function usageStoreWith(policies: GatewayUsagePolicy[]): GatewayUsageLimitStore {
  return {
    listPolicies: vi.fn(async () => policies),
    listPolicyUsage: vi.fn(async ({ policies: requested }) =>
      requested.map((entry) => ({
        policyId: entry.id,
        windowStart: 0,
        windowEnd: null,
        usedValue: 1,
        reservedValue: 0,
        requestCount: 1,
        availableValue: entry.limitValue - 1,
        updatedAt: 1,
      })),
    ),
    createPolicy: vi.fn(),
    updatePolicy: vi.fn(),
    deletePolicy: vi.fn(),
    listActivePolicies: vi.fn(),
    reserve: vi.fn(),
    settle: vi.fn(),
    cancel: vi.fn(),
    releaseStaleReservations: vi.fn(),
  } as GatewayUsageLimitStore;
}

function apiKey(id: string): ProjectApiKeyWithCreator {
  return {
    id,
    organizationId: 'org_1',
    scope: 'org',
    projectId: null,
    capabilities: ['workspace:read'],
    maskedSecretKey: 'sk_provon_...test',
    name: null,
    createdByUserId: 'user_1',
    createdAt: 1,
    lastUsedAt: null,
    createdBy: {
      userId: 'user_1',
      email: 'user@example.com',
      name: 'User',
    },
  };
}

function policy(id: string, apiKeyId: string): GatewayUsagePolicy {
  return {
    id,
    organizationId: 'org_1',
    projectId: 'project_1',
    apiKeyId,
    scopeType: 'api_key',
    scopeId: apiKeyId,
    model: null,
    metric: 'requests',
    mode: 'rate_limit',
    limitValue: 100,
    windowPolicy: 'minute',
    customWindowSeconds: null,
    timezone: 'UTC',
    enabled: true,
    action: 'block',
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
}

function sessionUser(role: SessionUser['organizations'][number]['role'] = 'OWNER'): SessionUser {
  return {
    id: 'user_1',
    email: 'user@example.com',
    canCreateOrganizations: true,
    organizations: [
      {
        id: 'org_1',
        name: 'Organization',
        kind: 'standard',
        role,
        projects: [{ id: 'project_1', name: 'Project', role, activatedAt: null }],
      },
    ],
  } as SessionUser;
}
