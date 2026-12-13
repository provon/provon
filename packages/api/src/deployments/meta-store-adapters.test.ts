import { describe, expect, it, vi } from 'vitest';
import type { GatewayUsageRuntimeStateStore } from '@provon/gateway/usage/limits';
import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import { DrizzleGatewayProviderKeyManagementStore } from '@provon/meta-store/gateway/provider-key-store';
import { DrizzleGatewayUsagePolicyStore } from '@provon/meta-store/gateway/usage-limit-store';
import { createMetaStoreApiAssemblyAdapters } from './meta-store-adapters.js';

const { loadSnapshot, settingsUpsert } = vi.hoisted(() => ({
  loadSnapshot: vi.fn(async () => ({
    organizationId: 'org-test',
    projectId: 'project-test',
    enabled: true,
    config: { providers: [] },
    observability: {},
    plugins: [],
    targets: [],
    usagePolicies: [],
    updatedAt: 1,
  })),
  settingsUpsert: vi.fn(async () => ({})),
}));
vi.mock('../gateway/runtime/project-resolver.js', () => ({
  createGatewayProjectRuntimeResolver: () => loadSnapshot,
}));
vi.mock('@provon/meta-store/gateway/settings-store', () => ({
  createDrizzleGatewaySettingsStore: () => ({
    get: vi.fn(),
    getEncryptedSecret: vi.fn(),
    upsert: settingsUpsert,
    delete: vi.fn(async () => undefined),
  }),
}));

describe('createMetaStoreApiAssemblyAdapters', () => {
  it('caches snapshots per database and invalidates them after settings writes', async () => {
    loadSnapshot.mockClear();
    const adapters = createMetaStoreApiAssemblyAdapters({
      credentialSecretKey: 'test-secret',
      createObservabilityServices: () => ({}) as never,
    });
    const metaDb = {};
    const resolve = adapters.createGatewayProjectRuntimeResolver!({ metaDb })!;
    const input = {
      requestContext: {
        organizationId: 'org-test',
        projectId: 'project-test',
        actor: { type: 'system' as const },
      },
      path: '/chat/completions',
      request: new Request('https://gateway.test'),
    };
    await Promise.all([resolve(input), resolve(input)]);
    await resolve(input);
    expect(loadSnapshot).toHaveBeenCalledOnce();
    const other = adapters.createGatewayProjectRuntimeResolver!({ metaDb: {} })!;
    await other(input);
    expect(loadSnapshot).toHaveBeenCalledTimes(2);
    const stores = adapters.createPlatformStores!({ metaDb, metaSql: {} as never });
    await stores.gatewaySettingsStore!.upsert({
      projectId: 'project-test',
      enabled: false,
      config: { providers: [] },
      encryptedSecret: undefined,
    });
    await resolve(input);
    expect(loadSnapshot).toHaveBeenCalledTimes(3);
  });

  it('invalidates after provider and usage-policy writes but not failed writes', async () => {
    loadSnapshot.mockClear();
    const deleteKey = vi
      .spyOn(DrizzleGatewayProviderKeyManagementStore.prototype, 'deleteKey')
      .mockResolvedValue(undefined);
    const deletePolicy = vi
      .spyOn(DrizzleGatewayUsagePolicyStore.prototype, 'deletePolicy')
      .mockResolvedValue(undefined);
    try {
      const adapters = createMetaStoreApiAssemblyAdapters({
        credentialSecretKey: 'test-secret',
        createObservabilityServices: () => ({}) as never,
      });
      const metaDb = {};
      const resolve = adapters.createGatewayProjectRuntimeResolver!({ metaDb })!;
      const input = {
        requestContext: {
          organizationId: 'org-test',
          projectId: 'project-test',
          actor: { type: 'system' as const },
        },
        path: '/chat/completions',
        request: new Request('https://gateway.test'),
      };
      await resolve(input);
      await adapters.createGatewayProviderKeyManager!({ metaDb })!.deleteKey({
        organizationId: 'org-test',
        projectId: 'project-test',
        keyId: 'key-test',
      });
      await resolve(input);
      expect(loadSnapshot).toHaveBeenCalledTimes(2);
      const usage = adapters.createGatewayUsageLimitStore!({ metaDb })!;
      await usage.deletePolicy({ organizationId: 'org-test', policyId: 'policy-test' });
      await resolve(input);
      expect(loadSnapshot).toHaveBeenCalledTimes(3);
      deletePolicy.mockRejectedValueOnce(new Error('write failed'));
      await expect(
        usage.deletePolicy({ organizationId: 'org-test', policyId: 'policy-test' }),
      ).rejects.toThrow('write failed');
      await resolve(input);
      expect(loadSnapshot).toHaveBeenCalledTimes(3);
    } finally {
      deleteKey.mockRestore();
      deletePolicy.mockRestore();
    }
  });

  it('exposes bounded product and work item wiring', () => {
    const adapters = createMetaStoreApiAssemblyAdapters({
      credentialSecretKey: 'test-secret',
      createObservabilityServices: () => ({}) as never,
    });

    const stores = adapters.createAnalysisStores({
      metaDb: {},
    });

    expect(stores.findingStore).toBeDefined();
    expect(stores.findingWorkItemStore).toBeDefined();
    expect(stores.diagnosticRuleStore).toBeDefined();
    expect(stores.findingHandoffService).toBeDefined();
    expect(stores.findingWorkItemSyncService).toBeDefined();
  });

  it('combines Meta Store policies with the injected Gateway usage runtime state', async () => {
    const listPolicyUsage = vi.fn(async () => []);
    const gatewayUsageRuntimeState = {
      listPolicyUsage,
      reserve: vi.fn(async () => ({ ok: true, reservations: [], decisions: [] }) as const),
      settle: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
      releaseStaleReservations: vi.fn(async () => ({ cancelled: 0, releasedValue: 0 })),
    } satisfies GatewayUsageRuntimeStateStore;
    const adapters = createMetaStoreApiAssemblyAdapters({
      credentialSecretKey: 'test-secret',
      gatewayUsageRuntimeState,
      createObservabilityServices: () => ({}) as never,
    });

    const store = adapters.createGatewayUsageLimitStore?.({ metaDb: {} });
    expect(store).toBeDefined();
    await expect(store!.listPolicyUsage({ policies: [], nowMs: 100 })).resolves.toEqual([]);
    expect(listPolicyUsage).toHaveBeenCalledWith({ policies: [], nowMs: 100 });
  });

  it('serves the deployment-supplied usage hook instead of dropping the option', () => {
    const hook = {} as GatewayModelUsageHook;
    const adapters = createMetaStoreApiAssemblyAdapters({
      credentialSecretKey: 'test-secret',
      gatewayModelUsageHook: hook,
      createObservabilityServices: () => ({}) as never,
    });

    expect(adapters.createGatewayModelUsageHook?.({ metaDb: {} })).toBe(hook);
  });

  it('wires upstream model discovery so the Node host does not answer 501', () => {
    const adapters = createMetaStoreApiAssemblyAdapters({
      credentialSecretKey: 'test-secret',
      createObservabilityServices: () => ({}) as never,
    });

    const discovery = adapters.createGatewayProviderModelDiscovery?.({ metaDb: {} });
    expect(discovery).toBeDefined();
    expect(typeof discovery?.discoverByKey).toBe('function');
    expect(typeof discovery?.enableModels).toBe('function');
  });
});
