import { describe, expect, it, vi } from 'vitest';
import type {
  ProjectApiKeyStore,
  ProjectApiKeyWithCreator,
} from '@provon/auth/credentials/project-api-key-store';
import type { GatewayUsageLimitStore, GatewayUsagePolicy } from '@provon/gateway/usage/limits';
import type { SessionUser } from '@provon/tenancy/session-user';
import { ProjectApiKeyService } from './service.js';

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

    const view = await service.getViewForUser(sessionUser(), 'project_1');

    expect(projectApiKeyStore.list).toHaveBeenCalledOnce();
    expect(usageStore.listPolicies).toHaveBeenCalledOnce();
    expect(usageStore.listPolicyUsage).toHaveBeenCalledOnce();
    expect(usageStore.listPolicyUsage).toHaveBeenCalledWith({
      policies,
      nowMs: expect.any(Number),
    });
    expect(view.project).toMatchObject({
      id: 'project_1',
      organizationId: 'org_1',
      name: 'Project',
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

    const view = await service.getViewForUser(sessionUser(), 'project_1');

    expect(usageStore.listPolicyUsage).not.toHaveBeenCalled();
    expect(view.apiKeys[0]?.usagePolicies).toEqual([]);
  });
});

function projectApiKeyStoreWith(keys: ProjectApiKeyWithCreator[]): ProjectApiKeyStore {
  return {
    list: vi.fn(async () => keys),
    create: vi.fn(),
    rename: vi.fn(),
    revoke: vi.fn(),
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
    projectId: 'project_1',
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

function sessionUser(): SessionUser {
  return {
    id: 'user_1',
    email: 'user@example.com',
    canCreateOrganizations: true,
    organizations: [
      {
        id: 'org_1',
        name: 'Organization',
        kind: 'standard',
        role: 'OWNER',
        projects: [{ id: 'project_1', name: 'Project', role: 'OWNER', activatedAt: null }],
      },
    ],
  } as SessionUser;
}
