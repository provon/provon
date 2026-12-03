import { describe, expect, it, vi } from 'vitest';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';

const { createMetaStoreGatewayRuntimeAdapters } = vi.hoisted(() => ({
  createMetaStoreGatewayRuntimeAdapters: vi.fn(() => ({})),
}));

vi.mock('@provon/api/gateway/runtime/adapters', () => ({
  createMetaStoreGatewayRuntimeAdapters,
}));

import { createApiAssemblyAdapters } from './api-adapters.js';

function baseOptions() {
  return {
    credentialSecretKey: 'test-secret',
    stateBackends: {},
    duckDBConnections: {},
    telemetryBackend: { kind: 'duckdb', localPath: ':memory:' },
    gatewayProviderRegistry: { manifests: [] },
  } as never;
}

describe('createApiAssemblyAdapters gateway base URL policy seam', () => {
  it('keeps the metadata policy store that invalidates cached snapshots on writes', () => {
    const replacement = vi.fn();
    createMetaStoreGatewayRuntimeAdapters.mockReturnValueOnce({
      createGatewayUsageLimitStore: replacement,
    });
    const adapters = createApiAssemblyAdapters(baseOptions());
    expect(adapters.createGatewayUsageLimitStore).toBeDefined();
    expect(adapters.createGatewayUsageLimitStore).not.toBe(replacement);
  });

  it('forwards the supplied policy reference into the gateway runtime adapters factory', () => {
    const gatewayBaseUrlPolicy: GatewayBaseUrlPolicy = {
      resolveHostname: vi.fn(async () => ['203.0.113.10']),
    };

    createApiAssemblyAdapters({ ...baseOptions(), gatewayBaseUrlPolicy });

    const callOptions = createMetaStoreGatewayRuntimeAdapters.mock.calls.at(-1)?.[0];
    expect(callOptions).toBeDefined();
    expect(callOptions?.gatewayBaseUrlPolicy).toBe(gatewayBaseUrlPolicy);
  });

  it('omits the policy key when no policy is supplied', () => {
    createMetaStoreGatewayRuntimeAdapters.mockClear();

    createApiAssemblyAdapters(baseOptions());

    const callOptions = createMetaStoreGatewayRuntimeAdapters.mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >;
    expect('gatewayBaseUrlPolicy' in callOptions).toBe(false);
  });
});
