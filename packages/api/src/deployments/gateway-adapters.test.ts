import { describe, expect, it } from 'vitest';
import { createMetaStoreGatewayDeploymentAdapters } from './gateway-adapters.js';
import { createManagedProviderProject } from '@provon/gateway/routing/managed-project';
import { resolveGatewayRequest } from '@provon/gateway/routing/resolve';
import { createDeploymentProviderRegistry } from '@provon/gateway/providers/registry';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import { encryptGatewayCredential } from '@provon/gateway/providers/credential-secrets';
import {
  managedProjectCredentials,
  managedProjectSnapshot,
  managedVendorTarget,
} from '../../../gateway/src/routing/__fixtures__/managed-model-targets.js';

describe('Gateway deployment Auto and official Provider assembly', () => {
  it('keeps bare auto project-scoped while explicit provon models use operator targets', async () => {
    const official = createManagedProviderProject({
      snapshot: managedProjectSnapshot(),
      credentials: managedProjectCredentials,
    });
    const projectId = 'caller-project';
    const authSecret = 'deployment-test-secret';
    const target = managedVendorTarget({
      id: 'project-byok',
      provider: 'deepseek',
      driverId: 'deepseek',
      alias: 'project-model',
      upstreamModelId: 'project-upstream',
    });
    const credential = target.credentials[0]!;
    credential.secret = await encryptGatewayCredential({
      authSecret,
      organizationId: 'caller-org',
      credentialId: credential.id,
      secret: JSON.stringify({ apiKey: 'project-byok-secret' }),
    });
    const snapshot: GatewayProjectRuntimeSnapshot = {
      organizationId: 'caller-org',
      enabled: true,
      config: { providers: [], autoRouter: { enabled: true } },
      targets: [target],
      observability: { traceCapture: { mode: 'off' } },
      plugins: [],
      usagePolicies: [],
      updatedAt: 1,
    };
    const adapters = createMetaStoreGatewayDeploymentAdapters({
      credentialSecretKey: authSecret,
      managedProvider: official,
    });
    const dependencies = { metaDb: {} as never };
    const routingResolver = adapters.createGatewayRoutingResolver!(dependencies)!;
    const upstreamResolver = adapters.createGatewayUpstreamResolver(dependencies);
    const providerRegistry = createDeploymentProviderRegistry({
      managedModels: ['provon/deepseek-flash'],
    });
    const resolve = (model: string) =>
      resolveGatewayRequest({
        requestContext: {
          organizationId: snapshot.organizationId,
          projectId,
          actor: { type: 'system' },
        },
        request: new Request('https://gateway.test/v1/chat/completions'),
        path: '/chat/completions',
        requestBodyText: JSON.stringify({ model, messages: [] }),
        runtimeSnapshot: snapshot,
        routingResolver,
        upstreamResolver,
        providerRegistry,
      });
    const auto = await resolve('auto');
    expect(auto.attempts).toHaveLength(1);
    expect(auto.attempts[0]).toMatchObject({
      requestedModel: 'auto',
      gatewayModel: 'project-model',
      upstreamModel: 'project-upstream',
      upstream: { targetId: 'project-byok', apiKey: 'project-byok-secret' },
    });
    snapshot.config.autoRouter = { enabled: false };
    expect((await resolve('auto')).attempts).toEqual([]);
    const explicit = await resolve('provon/deepseek-flash');
    expect(explicit.attempts).toHaveLength(2);
    expect(explicit.attempts[0]).toMatchObject({
      requestedModel: 'provon/deepseek-flash',
      gatewayModel: 'provon/deepseek-flash',
      upstreamModel: 'deepseek-chat',
      upstream: { targetId: 'deepseek-official', apiKey: 'sk-deepseek' },
    });
    expect((await resolve('provon/auto')).attempts).toEqual([]);
  });
});

describe('Meta Store deployment model discovery wiring', () => {
  it('exposes the shared discovery factory with discover/enable operations', () => {
    const adapters = createMetaStoreGatewayDeploymentAdapters({
      credentialSecretKey: 'deployment-test-secret',
    });

    const discovery = adapters.createGatewayProviderModelDiscovery?.({ metaDb: {} as never });
    expect(discovery).toBeDefined();
    expect(typeof discovery?.discoverByKey).toBe('function');
    expect(typeof discovery?.enableModels).toBe('function');
  });
});
