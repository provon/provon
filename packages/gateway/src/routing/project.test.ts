import { describe, expect, it } from 'vitest';
import { createGatewaySnapshotRoutingResolver, isAutoRouterReference } from './project.js';
import { createGatewaySnapshotUpstreamResolver, gatewayModelBindingSupports } from './targets.js';
import { resolveGatewayRequest } from './resolve.js';
import type { GatewayProjectRuntimeSnapshot } from './types.js';
import type { GatewayProviderKeyRuntimeTargetProjection } from '../providers/keys.js';
import { gatewayRequestCapabilityRequirements } from '../providers/capabilities.js';
const context = { organizationId: 'org', projectId: 'project', actor: { type: 'system' as const } };
function target(
  id: string,
  provider: string,
  driverId: string,
  upstreamModelId: string,
  gatewayModelId = 'logical-model',
): GatewayProviderKeyRuntimeTargetProjection {
  return {
    id,
    provider,
    driverId,
    providerKind: 'custom',
    displayName: id,
    enabled: true,
    authType: 'byok',
    baseUrl: null,
    endpointConfig: {
      mode: 'exact-url',
      endpointUrls: { 'chat-completions': 'https://api.deepseek.com/chat/completions' },
    },
    authScheme: { kind: 'bearer' },
    priority: 0,
    timeoutMs: null,
    retryPolicy: null,
    fallbackPolicy: null,
    circuitBreakerPolicy: null,
    headerOverrides: {},
    updatedAt: 1,
    credentials: [{ id: `${id}-key`, secret: id, enabled: true, priority: 0, updatedAt: 1 }],
    modelBindings: [
      {
        id: `${id}-model`,
        gatewayModelId,
        normalizedGatewayModelId: gatewayModelId,
        upstreamModelId,
        normalizedUpstreamModelId: upstreamModelId,
        enabled: true,
        source: 'manual',
        features: ['streaming'],
        endpointTypes: ['chat-completions'],
        contextWindow: 4096,
        maxOutputTokens: 512,
      },
    ],
  };
}
const snapshot: GatewayProjectRuntimeSnapshot = {
  organizationId: context.organizationId,
  enabled: true,
  targets: [
    target('official', 'deepseek', 'deepseek', 'official-model'),
    target('cf', 'cf-aig', 'deepseek', 'cloudflare-model'),
  ],
  config: {
    providers: [],
    modelPolicies: [
      {
        id: 'policy',
        modelPattern: 'logical-model',
        primary: { provider: 'deepseek', targetId: 'official' },
        fallbacks: [{ provider: 'cf-aig', targetId: 'cf' }],
      },
    ],
  },
  observability: { traceCapture: { mode: 'off' } },
  plugins: [],
  usagePolicies: [],
  updatedAt: 1,
};

describe('snapshot routing', () => {
  it('reserves the bare auto reference for Auto Router without claiming a provider namespace', () => {
    expect(isAutoRouterReference(' auto ')).toBe(true);
    expect(isAutoRouterReference('AUTO')).toBe(true);
    expect(isAutoRouterReference('provon/auto')).toBe(false);
    expect(isAutoRouterReference('openai/auto')).toBe(false);
  });

  it('routes auto across project bindings even when a model policy would otherwise match it', async () => {
    const autoSnapshot: GatewayProjectRuntimeSnapshot = {
      ...snapshot,
      config: {
        ...snapshot.config,
        autoRouter: { enabled: true },
        modelPolicies: [{ id: 'catch-all', modelPattern: '*', primary: { provider: 'missing' } }],
      },
    };
    const result = await resolveGatewayRequest({
      requestContext: context,
      request: new Request('https://gateway.test/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'auto', messages: [], stream: true }),
      path: '/chat/completions',
      runtimeSnapshot: autoSnapshot,
      routingResolver: createGatewaySnapshotRoutingResolver(),
      upstreamResolver: createGatewaySnapshotUpstreamResolver({
        resolveCredential: ({ credential }) => ({ apiKey: `key-${credential.secret}` }),
      }),
    });
    expect(result.modelReferences).toEqual([{ raw: 'auto', model: 'auto', order: 0 }]);
    expect(result.attempts).toHaveLength(2);
    expect(new Set(result.attempts.map((attempt) => attempt.upstreamModel))).toEqual(
      new Set(['official-model', 'cloudflare-model']),
    );
    expect(result.attempts.every((attempt) => attempt.requestedModel === 'auto')).toBe(true);
  });

  it('routes auto by default when the project config omits Auto Router', async () => {
    const result = await resolveGatewayRequest({
      requestContext: context,
      request: new Request('https://gateway.test/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'auto', messages: [], stream: true }),
      path: '/chat/completions',
      runtimeSnapshot: snapshot,
      routingResolver: createGatewaySnapshotRoutingResolver(),
      upstreamResolver: createGatewaySnapshotUpstreamResolver({
        resolveCredential: ({ credential }) => ({ apiKey: `key-${credential.secret}` }),
      }),
    });
    expect(result.attempts).toHaveLength(2);
    expect(new Set(result.attempts.map((attempt) => attempt.upstreamModel))).toEqual(
      new Set(['official-model', 'cloudflare-model']),
    );
  });

  it('fails closed for auto when its project router is disabled', async () => {
    const result = await resolveGatewayRequest({
      requestContext: context,
      request: new Request('https://gateway.test/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'auto', messages: [] }),
      path: '/chat/completions',
      runtimeSnapshot: {
        ...snapshot,
        config: { ...snapshot.config, autoRouter: { enabled: false } },
      },
      routingResolver: createGatewaySnapshotRoutingResolver(),
      upstreamResolver: createGatewaySnapshotUpstreamResolver({
        resolveCredential: () => ({ apiKey: 'key' }),
      }),
    });
    expect(result.attempts).toEqual([]);
  });
  it('routes one logical model to distinct provider targets and upstream names', async () => {
    const body = JSON.stringify({ model: 'logical-model', messages: [], stream: true });
    const result = await resolveGatewayRequest({
      requestContext: context,
      request: new Request('https://gateway.test/chat/completions'),
      requestBodyText: body,
      path: '/chat/completions',
      runtimeSnapshot: snapshot,
      routingResolver: createGatewaySnapshotRoutingResolver(),
      upstreamResolver: createGatewaySnapshotUpstreamResolver({
        resolveCredential: ({ credential }) => ({ apiKey: `key-${credential.secret}` }),
      }),
    });
    expect(result.attempts.map((a) => [a.provider, a.upstreamModel, a.upstream.apiKey])).toEqual([
      ['deepseek', 'official-model', 'key-official'],
      ['cf-aig', 'cloudflare-model', 'key-cf'],
    ]);
  });
  it('matches a provider-qualified model after parsing separates the provider prefix from the model', async () => {
    const official: GatewayProjectRuntimeSnapshot = {
      ...snapshot,
      targets: [
        target('official', 'deepseek', 'deepseek', 'deepseek-chat', 'provon/deepseek-flash'),
      ],
      config: {
        providers: [],
        modelPolicies: [
          {
            id: 'official',
            modelPattern: 'provon/deepseek-flash',
            primary: { provider: 'deepseek', targetId: 'official' },
          },
        ],
      },
    };

    const routes = await createGatewaySnapshotRoutingResolver()({
      requestContext: context,
      reference: {
        raw: 'provon/deepseek-flash',
        provider: 'provon',
        model: 'deepseek-flash',
        order: 0,
      },
      request: new Request('https://gateway.test/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'provon/deepseek-flash', messages: [] }),
      path: '/chat/completions',
      requirements: gatewayRequestCapabilityRequirements({
        path: '/chat/completions',
        requestBodyText: '{}',
      }),
      runtimeSnapshot: official,
    });

    expect(routes).toEqual([
      { provider: 'deepseek', targetId: 'official', gatewayModelId: 'provon/deepseek-flash' },
    ]);
  });

  it('inherits the primary alias model for same-model fallbacks', async () => {
    const aliased: GatewayProjectRuntimeSnapshot = {
      ...snapshot,
      targets: [
        target('official', 'deepseek', 'deepseek', 'official-model', 'gpt-5-mini'),
        target('cf', 'cf-aig', 'deepseek', 'cloudflare-model', 'gpt-5-mini'),
      ],
      config: {
        providers: [],
        modelPolicies: [
          {
            id: 'alias',
            modelPattern: 'support-model',
            primary: { provider: 'deepseek', targetId: 'official', gatewayModelId: 'gpt-5-mini' },
            fallbacks: [{ provider: 'cf-aig', targetId: 'cf' }],
          },
        ],
      },
    };
    const result = await resolveGatewayRequest({
      requestContext: context,
      request: new Request('https://gateway.test/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'support-model', messages: [], stream: true }),
      path: '/chat/completions',
      runtimeSnapshot: aliased,
      routingResolver: createGatewaySnapshotRoutingResolver(),
      upstreamResolver: createGatewaySnapshotUpstreamResolver({
        resolveCredential: ({ credential }) => ({ apiKey: `key-${credential.secret}` }),
      }),
    });
    expect(result.attempts.map((a) => [a.provider, a.gatewayModel, a.upstreamModel])).toEqual([
      ['deepseek', 'gpt-5-mini', 'official-model'],
      ['cf-aig', 'gpt-5-mini', 'cloudflare-model'],
    ]);
  });
  it('does not resolve a snapshot belonging to another organization', async () => {
    const input = {
      requestContext: { ...context, organizationId: 'other-org' },
      reference: { raw: 'logical-model', model: 'logical-model', order: 0 },
      request: new Request('https://gateway.test'),
      requestBodyText: '{}',
      path: '/chat/completions',
      requirements: gatewayRequestCapabilityRequirements({
        path: '/chat/completions',
        requestBodyText: '{}',
      }),
      runtimeSnapshot: snapshot,
    };
    expect(await createGatewaySnapshotRoutingResolver()(input)).toEqual([]);
  });
});

/**
 * Chat and decision models share one routing tree. These tests pin the
 * endpoint-agnostic contract: policies match model names for every endpoint,
 * while capability filtering keeps a decision-only binding out of chat
 * requests and vice versa.
 */
describe('chat/decision routing parity', () => {
  function decisionTarget(): GatewayProviderKeyRuntimeTargetProjection {
    const dec = target('liquid-key', 'liquid', 'liquid', 'd1.2-upstream', 'liquid/d1.2');
    dec.endpointConfig = {
      mode: 'exact-url',
      endpointUrls: { decisions: 'https://api.liquid.ai/decisions' },
    };
    const binding = dec.modelBindings[0]!;
    binding.endpointTypes = ['decisions'];
    binding.features = [];
    return dec;
  }

  function decisionSnapshot(config: GatewayProjectRuntimeSnapshot['config']) {
    return {
      ...context,
      enabled: true,
      targets: [decisionTarget()],
      config,
      observability: { traceCapture: { mode: 'off' } },
      plugins: [],
      usagePolicies: [],
      updatedAt: 1,
    } satisfies GatewayProjectRuntimeSnapshot;
  }

  const upstreamResolver = () =>
    createGatewaySnapshotUpstreamResolver({
      resolveCredential: () => ({ apiKey: 'key' }),
    });

  it('filters bindings by the request endpoint family', () => {
    const decisionBinding = {
      enabled: true,
      endpointTypes: ['decisions'] as const,
      features: [] as const,
    };
    expect(
      gatewayModelBindingSupports(decisionBinding, {
        endpoint: 'decisions',
        model: null,
        features: [],
      }),
    ).toBe(true);
    expect(
      gatewayModelBindingSupports(decisionBinding, {
        endpoint: 'chat-completions',
        model: null,
        features: [],
      }),
    ).toBe(false);
  });

  it('applies model policies to unqualified decision requests', async () => {
    const snapshotWithPolicy = decisionSnapshot({
      providers: [],
      modelPolicies: [
        {
          id: 'decision-policy',
          modelPattern: 'd1.2',
          primary: { provider: 'liquid', targetId: 'liquid-key' },
        },
      ],
    });
    const result = await resolveGatewayRequest({
      requestContext: context,
      request: new Request('https://gateway.test/decisions'),
      requestBodyText: JSON.stringify({ model: 'd1.2' }),
      path: '/decisions',
      runtimeSnapshot: snapshotWithPolicy,
      routingResolver: createGatewaySnapshotRoutingResolver(),
      upstreamResolver: upstreamResolver(),
    });
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]).toMatchObject({
      provider: 'liquid',
      path: '/decisions',
      upstreamModel: 'd1.2-upstream',
    });
  });

  it('does not route a decision-only provider target to chat requests', async () => {
    const snapshotWithPolicy = decisionSnapshot({
      providers: [],
      modelPolicies: [
        {
          id: 'decision-policy',
          modelPattern: 'd1.2',
          primary: { provider: 'liquid', targetId: 'liquid-key' },
        },
      ],
    });
    const result = await resolveGatewayRequest({
      requestContext: context,
      request: new Request('https://gateway.test/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'd1.2', messages: [] }),
      path: '/chat/completions',
      runtimeSnapshot: snapshotWithPolicy,
      routingResolver: createGatewaySnapshotRoutingResolver(),
      upstreamResolver: upstreamResolver(),
    });
    expect(result.attempts).toEqual([]);
  });

  it('lets Auto Router select decision bindings only for decision requests', async () => {
    const autoSnapshot = decisionSnapshot({ providers: [], autoRouter: { enabled: true } });

    const decisions = await resolveGatewayRequest({
      requestContext: context,
      request: new Request('https://gateway.test/decisions'),
      requestBodyText: JSON.stringify({ model: 'auto' }),
      path: '/decisions',
      runtimeSnapshot: autoSnapshot,
      routingResolver: createGatewaySnapshotRoutingResolver(),
      upstreamResolver: upstreamResolver(),
    });
    expect(decisions.attempts.map((attempt) => attempt.provider)).toEqual(['liquid']);

    const chat = await resolveGatewayRequest({
      requestContext: context,
      request: new Request('https://gateway.test/chat/completions'),
      requestBodyText: JSON.stringify({ model: 'auto', messages: [] }),
      path: '/chat/completions',
      runtimeSnapshot: autoSnapshot,
      routingResolver: createGatewaySnapshotRoutingResolver(),
      upstreamResolver: upstreamResolver(),
    });
    expect(chat.attempts).toEqual([]);
  });
});
