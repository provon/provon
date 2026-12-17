import type {
  GatewayProviderKeyStore,
  GatewayProviderKeyWithCredentials,
} from '@provon/gateway/providers/keys';
import type { GatewayTargetStateStore } from '@provon/gateway/routing/target-state';
import type { GatewayUsageLimitStore, GatewayUsagePolicy } from '@provon/gateway/usage/limits';
import { normalizeGatewayConfig } from '@provon/gateway/settings/schema';
import { toGatewayProviderKeyRuntimeTargetProjection } from '@provon/gateway/providers/keys';
import { encryptGatewayCredential } from '@provon/gateway/providers/credential-secrets';
import { describe, expect, it } from 'vitest';
import {
  createGatewayByokResolver,
  createGatewayProjectRuntimeResolver,
  createGatewayRoutingResolver,
} from './resolvers.js';

describe('createGatewayByokResolver', () => {
  it('resolves a credential-free custom provider with an exact endpoint', async () => {
    const base = gatewayTarget({
      id: 'target_custom',
      provider: 'internal-kimi',
      displayName: 'Internal Kimi',
      baseUrl: 'https://unused.example/v1',
      encryptedSecret: 'unused',
      credentialId: 'unused',
      endpointTypes: ['chat-completions'],
      priority: 0,
      gatewayModelId: 'kimi-2.7-code',
      upstreamModelId: 'kimi-2.7-code',
    });
    const target: GatewayProviderKeyWithCredentials = {
      ...base,
      driverId: 'openai-compatible',
      providerKind: 'custom',
      baseUrl: null,
      endpointConfig: {
        mode: 'exact-url',
        endpointUrls: {
          'chat-completions': 'https://models.example/custom/chat',
        },
        endpointBridges: {
          responses: 'chat-completions',
        },
      },
      authScheme: { kind: 'none' },
      credentials: [],
    };
    const resolver = createGatewayByokResolver({
      db: {} as never,
      credentialSecretKey: 'unused',
      keyStore: {
        async listEnabled() {
          return [target];
        },
      },
    });

    const result = await resolver({
      requestContext: requestContext(),
      provider: 'internal-kimi',
      path: '/chat/completions',
      request: new Request('https://gateway.test/gateway/v1/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'kimi-2.7-code' }),
      runtimeSnapshot: {
        ...runtimeSnapshot(),
        targets: [toGatewayProviderKeyRuntimeTargetProjection(target)],
      },
    } as never);

    expect(result).toMatchObject([
      {
        provider: 'internal-kimi',
        driverId: 'openai-compatible',
        apiKey: '',
        endpointConfig: {
          mode: 'exact-url',
          endpointUrls: {
            'chat-completions': 'https://models.example/custom/chat',
          },
          endpointBridges: {
            responses: 'chat-completions',
          },
        },
        authScheme: { kind: 'none' },
      },
    ]);

    const responsesResult = await resolver({
      requestContext: requestContext(),
      provider: 'internal-kimi',
      path: '/responses',
      request: new Request('https://gateway.test/gateway/v1/responses'),
      requestBodyText: JSON.stringify({ model: 'kimi-2.7-code', input: 'Hello' }),
      runtimeSnapshot: {
        ...runtimeSnapshot(),
        targets: [toGatewayProviderKeyRuntimeTargetProjection(target)],
      },
    } as never);

    expect(responsesResult).toHaveLength(1);
  });

  it('resolves BYOK upstreams from the runtime snapshot without D1 reads', async () => {
    const authSecret = 'test-auth-secret';
    const encryptedSecret = await encryptGatewayCredential({
      authSecret,
      projectId: 'project_1',
      credentialId: 'credential_1',
      secret: JSON.stringify({ apiKey: 'sk-key', headers: { 'x-key': 'yes' } }),
    });
    const embeddingsEncryptedSecret = await encryptGatewayCredential({
      authSecret,
      projectId: 'project_1',
      credentialId: 'credential_2',
      secret: JSON.stringify({ apiKey: 'sk-embeddings-target' }),
    });

    const targets: GatewayProviderKeyWithCredentials[] = [
      gatewayTarget({
        id: 'target_1',
        displayName: 'Primary OpenAI-compatible',
        baseUrl: 'https://api.openai.test/v1',
        encryptedSecret,
        credentialId: 'credential_1',
        endpointTypes: ['chat-completions'],
        features: ['tool-calling', 'vision-input'],
        priority: 0,
        headerOverrides: { 'x-key-override': 'true' },
      }),
      gatewayTarget({
        id: 'target_2',
        displayName: 'Embeddings OpenAI-compatible',
        baseUrl: 'https://api.embeddings.test/v1',
        encryptedSecret: embeddingsEncryptedSecret,
        credentialId: 'credential_2',
        endpointTypes: ['embeddings'],
        priority: 1,
      }),
    ];
    const snapshot = {
      ...runtimeSnapshot(),
      targets: targets.map(toGatewayProviderKeyRuntimeTargetProjection),
    };
    const targetProjectionCache = new MemoryTargetProjectionCache();
    let keyListCalls = 0;
    const keyStore: GatewayProviderKeyStore = {
      async listEnabled() {
        keyListCalls += 1;
        return targets;
      },
    };

    const resolver = createGatewayByokResolver({
      db: {} as never,
      credentialSecretKey: authSecret,
      targetCacheTtlMs: 60_000,
      targetProjectionCache,
      now: () => 10_000,
      keyStore,
    });
    const result = await resolver({
      requestContext: requestContext(),
      provider: 'openai-compatible',
      path: '/chat/completions',
      request: new Request('https://gateway.test/gateway/v1/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'gpt-4o' }),
      runtimeSnapshot: snapshot,
    } as never);

    expect(result).toMatchObject([
      {
        provider: 'openai-compatible',
        apiKey: 'sk-key',
        baseUrl: 'https://api.openai.test/v1',
        targetId: 'target_1',
        target: {
          id: 'target_1',
          displayName: 'Primary OpenAI-compatible',
        },
        credential: {
          id: 'credential_1',
        },
        headers: {
          'x-key': 'yes',
          'x-key-override': 'true',
        },
      },
    ]);

    const embeddingsResult = await resolver({
      requestContext: requestContext(),
      provider: 'openai-compatible',
      path: '/embeddings',
      request: new Request('https://gateway.test/gateway/v1/embeddings'),
      requestBodyText: JSON.stringify({ model: 'gpt-4o', input: 'hello' }),
      runtimeSnapshot: snapshot,
    } as never);

    expect(embeddingsResult).toMatchObject([
      {
        provider: 'openai-compatible',
        apiKey: 'sk-embeddings-target',
        baseUrl: 'https://api.embeddings.test/v1',
        targetId: 'target_2',
      },
    ]);

    await resolver({
      requestContext: requestContext(),
      provider: 'openai-compatible',
      path: '/chat/completions',
      request: new Request('https://gateway.test/gateway/v1/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'gpt-4o' }),
      runtimeSnapshot: snapshot,
    } as never);
    expect(keyListCalls).toBe(0);

    const secondResolver = createGatewayByokResolver({
      db: {} as never,
      credentialSecretKey: authSecret,
      targetCacheTtlMs: 60_000,
      targetProjectionCache,
      now: () => 10_000,
      keyStore,
    });
    await expect(
      secondResolver({
        requestContext: requestContext(),
        provider: 'openai-compatible',
        path: '/chat/completions',
        request: new Request('https://gateway.test/gateway/v1/chat/completions'),
        requestBodyText: JSON.stringify({ model: 'gpt-4o' }),
        runtimeSnapshot: snapshot,
      } as never),
    ).resolves.toMatchObject([{ apiKey: 'sk-key', targetId: 'target_1' }]);
    expect(keyListCalls).toBe(0);
    const serializedCache = JSON.stringify([...targetProjectionCache.values.values()]);
    expect(serializedCache).not.toContain('"apiKey"');
    expect(serializedCache).not.toContain('sk-key');
  });

  it('attaches provider key model bindings for upstream model rewriting', async () => {
    const authSecret = 'test-auth-secret';
    const encryptedSecret = await encryptGatewayCredential({
      authSecret,
      projectId: 'project_1',
      credentialId: 'credential_openrouter',
      secret: JSON.stringify({ apiKey: 'sk-openrouter' }),
    });
    const target = gatewayTarget({
      id: 'target_openrouter',
      provider: 'openrouter',
      displayName: 'OpenRouter primary',
      baseUrl: 'https://openrouter.ai/api/v1',
      encryptedSecret,
      credentialId: 'credential_openrouter',
      endpointTypes: ['chat-completions'],
      priority: 0,
      gatewayModelId: 'gpt-4o',
      upstreamModelId: 'openai/gpt-4o',
    });
    const keyStore: GatewayProviderKeyStore = {
      async listEnabled() {
        return [target];
      },
    };
    const resolver = createGatewayByokResolver({
      db: {} as never,
      credentialSecretKey: authSecret,
      keyStore,
      now: () => 10_000,
    });

    await expect(
      resolver({
        requestContext: requestContext(),
        provider: 'openrouter',
        targetId: 'target_openrouter',
        path: '/chat/completions',
        request: new Request('https://gateway.test/gateway/v1/chat/completions'),
        requestBodyText: JSON.stringify({ model: 'gpt-4o', messages: [] }),
        runtimeSnapshot: {
          ...runtimeSnapshot(),
          targets: [toGatewayProviderKeyRuntimeTargetProjection(target)],
        },
      } as never),
    ).resolves.toMatchObject([
      {
        provider: 'openrouter',
        apiKey: 'sk-openrouter',
        targetId: 'target_openrouter',
        modelBinding: {
          gatewayModelId: 'gpt-4o',
          upstreamModelId: 'openai/gpt-4o',
        },
      },
    ]);
  });

  it('bounds credential target state reads and decrypts only allowed credentials', async () => {
    const authSecret = 'test-auth-secret';
    const encryptedSecret = await encryptGatewayCredential({
      authSecret,
      projectId: 'project_1',
      credentialId: 'credential_1',
      secret: JSON.stringify({ apiKey: 'sk-key' }),
    });
    const target = gatewayTarget({
      id: 'target_1',
      displayName: 'Primary OpenAI-compatible',
      baseUrl: 'https://api.openai.test/v1',
      encryptedSecret,
      credentialId: 'credential_1',
      endpointTypes: ['chat-completions'],
      priority: 0,
    });
    target.credentials = [
      ...target.credentials,
      ...Array.from({ length: 5 }, (_, index) => ({
        ...target.credentials[0]!,
        id: `credential_${index + 2}`,
        encryptedSecret: 'not-a-valid-encrypted-secret',
      })),
    ];
    const keyStore: GatewayProviderKeyStore = {
      async listEnabled() {
        return [target];
      },
    };
    let inFlight = 0;
    let maxInFlight = 0;
    const targetStateStore: GatewayTargetStateStore = {
      async shouldAttempt(input) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        const allowed = input.credentialId === 'credential_1';
        return {
          allowed,
          availability: allowed ? 'available' : 'invalid',
          reason: allowed ? null : 'blocked',
          unavailableUntilMs: null,
          snapshot: null,
        };
      },
      async recordAttemptStart() {
        throw new Error('not implemented');
      },
      async recordAttemptOutcome() {
        throw new Error('not implemented');
      },
      async clear() {},
    };

    const resolver = createGatewayByokResolver({
      db: {} as never,
      credentialSecretKey: authSecret,
      keyStore,
      targetStateStore,
      now: () => 10_000,
    });

    await expect(
      resolver({
        requestContext: requestContext(),
        provider: 'openai-compatible',
        path: '/chat/completions',
        request: new Request('https://gateway.test/gateway/v1/chat/completions'),
        requestBodyText: JSON.stringify({ model: 'gpt-4o' }),
        runtimeSnapshot: {
          ...runtimeSnapshot(),
          targets: [toGatewayProviderKeyRuntimeTargetProjection(target)],
        },
      } as never),
    ).resolves.toMatchObject([{ apiKey: 'sk-key', credential: { id: 'credential_1' } }]);
    expect(maxInFlight).toBe(4);
  });

  it('uses admission budget headroom without querying usage policies', async () => {
    const authSecret = 'test-auth-secret';
    const encryptedSecret = await encryptGatewayCredential({
      authSecret,
      projectId: 'project_1',
      credentialId: 'credential_1',
      secret: JSON.stringify({ apiKey: 'sk-key' }),
    });
    const targets = [
      gatewayTarget({
        id: 'target_1',
        displayName: 'Primary OpenAI-compatible',
        baseUrl: 'https://api.openai.test/v1',
        encryptedSecret,
        credentialId: 'credential_1',
        endpointTypes: ['chat-completions'],
        priority: 0,
      }),
    ];
    const keyStore: GatewayProviderKeyStore = {
      async listEnabled() {
        return targets;
      },
    };
    const policy = usagePolicy('policy_budget', 25);
    let listActivePoliciesCalls = 0;
    let listPolicyUsageInput: Parameters<GatewayUsageLimitStore['listPolicyUsage']>[0] | null =
      null;
    const usageLimitStore: GatewayUsageLimitStore = {
      async listPolicies() {
        throw new Error('listPolicies should not be called for budget headroom');
      },
      async createPolicy() {
        throw new Error('not implemented');
      },
      async updatePolicy() {
        throw new Error('not implemented');
      },
      async deletePolicy() {
        throw new Error('not implemented');
      },
      async listActivePolicies() {
        listActivePoliciesCalls += 1;
        return [policy];
      },
      async listPolicyUsage(input) {
        listPolicyUsageInput = input;
        return [
          {
            policyId: policy.id,
            windowStart: 0,
            windowEnd: 60_000,
            usedValue: 10,
            reservedValue: 5,
            requestCount: 2,
            availableValue: 10,
            updatedAt: 10_000,
          },
        ];
      },
      async reserve() {
        return { ok: true, reservations: [], decisions: [] };
      },
      async settle() {},
      async cancel() {},
      async releaseStaleReservations() {
        return { cancelled: 0, releasedValue: 0 };
      },
    };

    const resolver = createGatewayByokResolver({
      db: {} as never,
      credentialSecretKey: authSecret,
      keyStore,
      usageLimitStore,
      now: () => 10_000,
    });

    const result = await resolver({
      requestContext: requestContext(),
      provider: 'openai-compatible',
      path: '/chat/completions',
      request: new Request('https://gateway.test/gateway/v1/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'gpt-4o' }),
      runtimeSnapshot: {
        ...runtimeSnapshot(),
        targets: targets.map(toGatewayProviderKeyRuntimeTargetProjection),
      },
      runtimeHints: { budgetHeadroom: 10 },
    } as never);

    expect(result).toMatchObject([
      {
        targetId: 'target_1',
        routingSignals: {
          budgetHeadroom: 10,
        },
      },
    ]);
    expect(listActivePoliciesCalls).toBe(0);
    expect(listPolicyUsageInput).toBeNull();
  });
});

describe('createGatewayProjectRuntimeResolver', () => {
  it('projects encrypted provider credentials into runtime snapshots', async () => {
    const authSecret = 'test-auth-secret';
    const encryptedSecret = await encryptGatewayCredential({
      authSecret,
      projectId: 'project_1',
      credentialId: 'credential_snapshot',
      secret: JSON.stringify({ apiKey: 'sk-snapshot-secret' }),
    });
    const target = gatewayTarget({
      id: 'target_snapshot',
      displayName: 'Snapshot Target',
      baseUrl: 'https://api.snapshot.test/v1',
      encryptedSecret,
      credentialId: 'credential_snapshot',
      endpointTypes: ['chat-completions'],
      priority: 0,
      headerOverrides: { 'x-key-override': 'secret-ish' },
    });
    let runtimeTargetQuery: Parameters<GatewayProviderKeyStore['listEnabled']>[0] | null = null;
    const resolver = createGatewayProjectRuntimeResolver({
      db: gatewaySettingsDb({ providers: [], autoRouter: { enabled: true } }),
      ruleStore: emptyRuleStore,
      usagePolicyStore: {
        async listRuntimePolicies() {
          return [];
        },
      },
      keyStore: {
        async listEnabled(input) {
          runtimeTargetQuery = input;
          return [target];
        },
      },
      now: () => 10_000,
    });

    const snapshot = await resolver({
      requestContext: requestContext(),
      path: '/chat/completions',
      request: new Request('https://gateway.test/gateway/v1/chat/completions'),
    });

    expect(runtimeTargetQuery).toMatchObject({
      organizationId: 'org_1',
      projectId: 'project_1',
    });
    expect(runtimeTargetQuery).not.toHaveProperty('authType');
    expect(snapshot?.targets).toEqual([
      expect.objectContaining({
        id: 'target_snapshot',
        provider: 'openai-compatible',
        credentials: expect.arrayContaining([
          expect.objectContaining({
            id: 'credential_snapshot',
            enabled: true,
            priority: 0,
            updatedAt: 1,
          }),
        ]),
      }),
    ]);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).toContain(encryptedSecret);
    expect(serialized).not.toContain('apiKey');
    expect(serialized).not.toContain('sk-snapshot-secret');
    expect(serialized).toContain('headerOverrides');
  });

  it('fails when the gateway settings schema is missing', async () => {
    const error = new Error('no such table: project_capabilities');
    const resolver = createGatewayProjectRuntimeResolver({
      db: failingGatewaySettingsDb(error),
      ruleStore: emptyRuleStore,
      usagePolicyStore: {
        async listRuntimePolicies() {
          return [];
        },
      },
      keyStore: {
        async listEnabled() {
          return [];
        },
      },
    });

    await expect(
      resolver({
        requestContext: requestContext(),
        path: '/chat/completions',
        request: new Request('https://gateway.test/gateway/v1/chat/completions'),
      }),
    ).rejects.toBe(error);
  });

  it('fails when the provider key schema is missing', async () => {
    const error = new Error('no such table: gateway_provider_keys');
    const resolver = createGatewayProjectRuntimeResolver({
      db: gatewaySettingsDb({}),
      ruleStore: emptyRuleStore,
      usagePolicyStore: {
        async listRuntimePolicies() {
          return [];
        },
      },
      keyStore: {
        async listEnabled() {
          throw error;
        },
      },
    });

    await expect(
      resolver({
        requestContext: requestContext(),
        path: '/chat/completions',
        request: new Request('https://gateway.test/gateway/v1/chat/completions'),
      }),
    ).rejects.toBe(error);
  });
});

describe('createGatewayRoutingResolver', () => {
  it('uses runtime snapshot target projections for Auto Router without loading provider keys', async () => {
    const target = gatewayTarget({
      id: 'target_auto',
      displayName: 'Auto Target',
      baseUrl: 'https://api.auto.test/v1',
      encryptedSecret: 'encrypted-auto-secret',
      credentialId: 'credential_auto',
      endpointTypes: ['chat-completions'],
      priority: 0,
      gatewayModelId: 'gpt-4o',
      upstreamModelId: 'openai/gpt-4o',
    });
    let keyListCalls = 0;
    const resolver = createGatewayRoutingResolver({
      db: {} as never,
      keyStore: {
        async listEnabled() {
          keyListCalls += 1;
          throw new Error('Auto Router should use runtime snapshot targets');
        },
      },
      now: () => 10_000,
    });

    await expect(
      resolver({
        requestContext: requestContext(),
        reference: { raw: 'auto', model: 'auto', order: 0 },
        path: '/chat/completions',
        request: new Request('https://gateway.test/gateway/v1/chat/completions'),
        requestBodyText: JSON.stringify({ model: 'auto', messages: [] }),
        runtimeSnapshot: {
          ...runtimeSnapshot(),
          config: normalizeGatewayConfig({ autoRouter: { enabled: true } }),
          targets: [toGatewayProviderKeyRuntimeTargetProjection(target)],
        },
      }),
    ).resolves.toEqual([
      {
        provider: 'openai-compatible',
        authType: 'byok',
        targetId: 'target_auto',
        gatewayModelId: 'gpt-4o',
        upstreamModelId: 'openai/gpt-4o',
      },
    ]);
    expect(keyListCalls).toBe(0);
  });
});

class MemoryTargetProjectionCache {
  readonly values = new Map<string, unknown>();

  async getJson<T>(key: string): Promise<T | null> {
    return (this.values.get(key) as T | undefined) ?? null;
  }

  async putJson<T>(key: string, value: T): Promise<void> {
    this.values.set(key, value);
  }
}

function gatewayTarget(input: {
  id: string;
  provider?: string;
  displayName: string;
  baseUrl: string;
  encryptedSecret: string;
  credentialId: string;
  endpointTypes: GatewayProviderKeyWithCredentials['modelBindings'][number]['endpointTypes'];
  features?: GatewayProviderKeyWithCredentials['modelBindings'][number]['features'];
  priority: number;
  headerOverrides?: Record<string, string>;
  gatewayModelId?: string;
  upstreamModelId?: string;
}): GatewayProviderKeyWithCredentials {
  const provider = input.provider ?? 'openai-compatible';
  const gatewayModelId = input.gatewayModelId ?? 'gpt-4o';
  const upstreamModelId = input.upstreamModelId ?? gatewayModelId;
  return {
    id: input.id,
    organizationId: 'org_1',
    projectId: 'project_1',
    provider,
    driverId: provider,
    providerKind: 'preset',
    displayName: input.displayName,
    enabled: true,
    baseUrl: input.baseUrl,
    endpointConfig: null,
    authScheme: null,
    authType: 'byok',
    priority: input.priority,
    timeoutMs: null,
    fallbackPolicy: null,
    retryPolicy: null,
    circuitBreakerPolicy: null,
    headerOverrides: input.headerOverrides ?? {},
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    credentials: [
      {
        id: input.credentialId,
        organizationId: 'org_1',
        projectId: 'project_1',
        keyId: input.id,
        label: null,
        encryptedSecret: input.encryptedSecret,
        enabled: true,
        priority: 0,
        createdAt: 1,
        updatedAt: 1,
        deletedAt: null,
      },
    ],
    modelBindings: [
      {
        id: `${input.id}:binding`,
        organizationId: 'org_1',
        projectId: 'project_1',
        keyId: input.id,
        gatewayModelId,
        normalizedGatewayModelId: gatewayModelId.toLowerCase(),
        upstreamModelId,
        normalizedUpstreamModelId: upstreamModelId.toLowerCase(),
        endpointTypes: input.endpointTypes,
        features: input.features ?? [],
        metadata: {},
        source: 'manual',
        enabled: true,
        contextWindow: null,
        maxOutputTokens: null,
        pricingProfileId: null,
        lastSyncedAt: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

function usagePolicy(id: string, limitValue: number): GatewayUsagePolicy {
  return {
    id,
    organizationId: 'org_1',
    projectId: 'project_1',
    apiKeyId: 'key_1',
    scopeType: 'api_key',
    scopeId: 'key_1',
    model: 'gpt-4o',
    metric: 'cost_usd',
    mode: 'budget',
    limitValue,
    windowPolicy: 'month',
    customWindowSeconds: null,
    timezone: 'UTC',
    enabled: true,
    action: 'block',
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
}

function requestContext() {
  return {
    organizationId: 'org_1',
    projectId: 'project_1',
    actor: {
      type: 'api_key',
      apiKeyId: 'key_1',
      apiKeyCapabilities: ['gateway:invoke'],
      apiKeyScope: {
        type: 'project',
        orgId: 'org_1',
        projectId: 'project_1',
      },
      accessState: 'active',
    },
  };
}

function runtimeSnapshot() {
  return {
    organizationId: 'org_1',
    projectId: 'project_1',
    enabled: true,
    config: normalizeGatewayConfig({}),
    observability: {},
    plugins: [],
    targets: [],
    usagePolicies: [],
    updatedAt: 1,
  };
}

const emptyRuleStore = {
  listRules: async () => [],
  getFamilySettings: async () => null,
} as never;

function gatewaySettingsDb(configJson: Record<string, unknown>) {
  const row = {
    projectId: 'project_1',
    kind: 'gateway',
    enabled: true,
    status: 'configured',
    configJson,
    encryptedSecret: null,
    lastSyncAt: null,
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
  };
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve([row]),
        }),
      }),
    }),
  } as never;
}

function failingGatewaySettingsDb(error: Error) {
  return {
    select: () => {
      throw error;
    },
  } as never;
}
