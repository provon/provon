import { describe, expect, it, vi } from 'vitest';
import { SingleTenantAuthResolver, RejectUnauthenticatedAuthResolver } from '@provon/auth/resolver';
import {
  buildGatewayCapabilityMatrix,
  type GatewayCapabilityMatrix,
} from '@provon/gateway/providers/capabilities';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import { buildGatewayProviderCatalog } from '../catalog/index.js';
import { projectGatewaySystemTopology } from './system-topology.js';
import { createGatewayManagementRoutes } from './routes.js';

const snapshot: GatewayProjectRuntimeSnapshot = {
  organizationId: 'orgtest',
  projectId: 'protest',
  enabled: true,
  config: { providers: [], autoRouter: { enabled: true }, modelPolicies: [] },
  observability: { traceCapture: { mode: 'filtered' } },
  plugins: [],
  targets: [],
  usagePolicies: [],
  updatedAt: null,
};
const key = {
  id: 'key_1',
  provider: 'openai',
  driverId: 'openai',
  providerKind: 'preset' as const,
  displayName: 'OpenAI',
  enabled: true,
  baseUrl: null,
  authType: 'byok' as const,
  requiresCredential: true,
  priority: 0,
  credentialCount: 1,
  enabledCredentialCount: 1,
  endpoints: [
    {
      endpoint: 'chat-completions' as const,
      status: 'available' as const,
      bridgesTo: null,
      modelBindingCount: null,
      features: [],
      sources: [],
    },
  ],
  modelBindings: [],
};
const matrix: GatewayCapabilityMatrix = {
  ...buildGatewayCapabilityMatrix(),
  keys: [
    key,
    { ...key, id: 'key_2' },
    { ...key, id: 'key_3', provider: 'anthropic', enabled: false },
  ],
};

describe('project system topology projection', () => {
  it('counts provider namespaces once and includes managed providers without requiring customer credentials', () => {
    const catalog = buildGatewayProviderCatalog();
    const managedCount = catalog.providers.filter((provider) => provider.managed).length;
    const topology = projectGatewaySystemTopology(snapshot, matrix, catalog);
    expect(topology).toMatchObject({
      configuredProviderCount: 2 + managedCount,
      readyProviderCount: 1 + managedCount,
      autoRouterEnabled: true,
      traceCaptureMode: 'filtered',
    });
    expect(
      projectGatewaySystemTopology({ ...snapshot, enabled: false }, matrix, catalog),
    ).toMatchObject({ gatewayEnabled: false, readyProviderCount: 1 + managedCount });
    expect(
      projectGatewaySystemTopology(null, buildGatewayCapabilityMatrix(), catalog).traceCaptureMode,
    ).toBe('off');
  });

  it('returns only safe project configuration, with authentication and one runtime resolution', async () => {
    const resolver = vi.fn(() => snapshot);
    const app = createGatewayManagementRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: 'orgtest',
        projectId: 'protest',
      }),
      projectRuntimeResolver: resolver,
      capabilityMatrixResolver: () => matrix,
    });
    const url = '/v1/projects/protest/gateway/system-topology';
    const unauthenticated = createGatewayManagementRoutes({
      authResolver: new RejectUnauthenticatedAuthResolver(),
    });
    expect((await unauthenticated.request(url)).status).toBe(401);
    expect((await app.request('/v1/projects/another/gateway/system-topology')).status).toBe(403);
    const response = await app.request(url, { headers: { authorization: 'Bearer provon' } });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(Object.keys(result).sort()).toEqual(
      [
        'autoRouterEnabled',
        'configuredProviderCount',
        'gatewayEnabled',
        'guardrailsActive',
        'modelPolicyCount',
        'readyProviderCount',
        'traceCaptureMode',
      ].sort(),
    );
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(resolver).toHaveBeenCalledWith(
      expect.objectContaining({
        requestContext: expect.objectContaining({ projectId: 'protest' }),
      }),
    );
  });
});
