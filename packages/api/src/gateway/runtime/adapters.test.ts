import { describe, expect, it, vi } from 'vitest';

const { createGatewayByokResolver, createGatewayRoutingResolver } = vi.hoisted(() => ({
  createGatewayByokResolver: vi.fn(() => async () => null),
  createGatewayRoutingResolver: vi.fn(() => async () => []),
}));

vi.mock('./resolvers.js', () => ({
  createGatewayByokResolver,
  createGatewayRoutingResolver,
}));

import { createMetaStoreGatewayRuntimeAdapters } from './adapters.js';

describe('createMetaStoreGatewayRuntimeAdapters gateway base URL policy', () => {
  it('forwards the policy reference into the BYOK upstream resolver options', () => {
    const gatewayBaseUrlPolicy = { resolveHostname: async () => ['203.0.113.10'] };

    const adapters = createMetaStoreGatewayRuntimeAdapters({
      credentialSecretKey: 'test-secret',
      gatewayBaseUrlPolicy,
    });
    adapters.createGatewayUpstreamResolver({ metaDb: {} as never });

    expect(createGatewayByokResolver).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrlPolicy: gatewayBaseUrlPolicy }),
    );
  });

  it('does not pass a policy key when none is supplied', () => {
    createGatewayByokResolver.mockClear();

    const adapters = createMetaStoreGatewayRuntimeAdapters({
      credentialSecretKey: 'test-secret',
    });
    adapters.createGatewayUpstreamResolver({ metaDb: {} as never });

    const options = createGatewayByokResolver.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect('baseUrlPolicy' in options).toBe(false);
  });
});
