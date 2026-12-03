import { describe, expect, it } from 'vitest';
import { toGatewayProviderKeyRuntimeTargetProjection } from './keys.js';

describe('Gateway provider key runtime projection', () => {
  it('keeps routing fields and strips management-only columns', () => {
    const projection = toGatewayProviderKeyRuntimeTargetProjection({
      id: 'key_1',
      organizationId: 'org_1',
      projectId: 'proj_1',
      provider: 'openai',
      driverId: 'openai',
      providerKind: 'preset',
      displayName: 'OpenAI production',
      enabled: true,
      endpointConfig: null,
      authScheme: { kind: 'bearer' },
      baseUrl: null,
      authType: 'byok',
      priority: 10,
      timeoutMs: 30_000,
      fallbackPolicy: null,
      retryPolicy: null,
      circuitBreakerPolicy: null,
      headerOverrides: { 'x-tenant': 'provon' },
      createdAt: 1,
      updatedAt: 2,
      deletedAt: null,
      credentials: [
        {
          id: 'cred_1',
          organizationId: 'org_1',
          projectId: 'proj_1',
          keyId: 'key_1',
          label: 'primary',
          encryptedSecret: 'encrypted-1',
          enabled: true,
          priority: 1,
          createdAt: 1,
          updatedAt: 2,
          deletedAt: null,
        },
      ],
      modelBindings: [
        {
          id: 'binding_1',
          organizationId: 'org_1',
          projectId: 'proj_1',
          keyId: 'key_1',
          gatewayModelId: 'openai/gpt-4o-mini',
          normalizedGatewayModelId: 'openai/gpt-4o-mini',
          upstreamModelId: 'gpt-4o-mini',
          normalizedUpstreamModelId: 'gpt-4o-mini',
          endpointTypes: ['chat-completions'],
          features: ['streaming'],
          metadata: { syncedFrom: 'upstream' },
          source: 'upstream_sync',
          enabled: true,
          contextWindow: 128_000,
          maxOutputTokens: 16_384,
          pricingProfileId: null,
          lastSyncedAt: 2,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    });

    expect(projection).toEqual({
      id: 'key_1',
      provider: 'openai',
      driverId: 'openai',
      providerKind: 'preset',
      displayName: 'OpenAI production',
      enabled: true,
      authType: 'byok',
      baseUrl: null,
      endpointConfig: null,
      authScheme: { kind: 'bearer' },
      priority: 10,
      timeoutMs: 30_000,
      fallbackPolicy: null,
      retryPolicy: null,
      circuitBreakerPolicy: null,
      headerOverrides: { 'x-tenant': 'provon' },
      updatedAt: 2,
      credentials: [
        { id: 'cred_1', secret: 'encrypted-1', enabled: true, priority: 1, updatedAt: 2 },
      ],
      modelBindings: [
        {
          id: 'binding_1',
          gatewayModelId: 'openai/gpt-4o-mini',
          normalizedGatewayModelId: 'openai/gpt-4o-mini',
          upstreamModelId: 'gpt-4o-mini',
          normalizedUpstreamModelId: 'gpt-4o-mini',
          endpointTypes: ['chat-completions'],
          features: ['streaming'],
          enabled: true,
          source: 'upstream_sync',
          contextWindow: 128_000,
          maxOutputTokens: 16_384,
        },
      ],
    });
  });

  it('projects an empty key without inventing credentials or bindings', () => {
    const projection = toGatewayProviderKeyRuntimeTargetProjection({
      id: 'key_2',
      organizationId: 'org_1',
      projectId: 'proj_1',
      provider: 'openai-compatible',
      driverId: 'openai-compatible',
      providerKind: 'custom',
      displayName: 'Self-hosted',
      enabled: false,
      endpointConfig: {
        mode: 'base-url',
        baseUrl: 'https://models.example/v1',
        enabledEndpoints: ['chat-completions'],
      },
      authScheme: null,
      baseUrl: null,
      authType: 'byok',
      priority: 1000,
      timeoutMs: null,
      fallbackPolicy: null,
      retryPolicy: null,
      circuitBreakerPolicy: null,
      headerOverrides: {},
      createdAt: 1,
      updatedAt: 3,
      deletedAt: null,
      credentials: [],
      modelBindings: [],
    });

    expect(projection.credentials).toEqual([]);
    expect(projection.modelBindings).toEqual([]);
    expect(projection.providerKind).toBe('custom');
    expect(projection.authType).toBe('byok');
  });
});
