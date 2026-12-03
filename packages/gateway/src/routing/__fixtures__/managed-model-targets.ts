import type { GatewayProjectRuntimeSnapshot } from '../types.js';
import type { GatewayProviderKeyRuntimeTargetProjection } from '../../providers/keys.js';

/** A vendor target serving one managed alias, used by managed project tests. */
export function managedVendorTarget(
  overrides: Partial<GatewayProviderKeyRuntimeTargetProjection> & {
    id: string;
    provider: string;
    driverId: string;
    alias: string;
    upstreamModelId: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    features?: GatewayProviderKeyRuntimeTargetProjection['modelBindings'][number]['features'];
  },
): GatewayProviderKeyRuntimeTargetProjection {
  const {
    alias,
    upstreamModelId,
    contextWindow = 8192,
    maxOutputTokens = 1024,
    features = ['streaming'],
    ...target
  } = overrides;
  return {
    providerKind: 'preset',
    displayName: target.id,
    enabled: true,
    authType: 'byok',
    baseUrl: null,
    endpointConfig: {
      mode: 'exact-url',
      endpointUrls: { 'chat-completions': `https://${target.id}.example.test/chat/completions` },
    },
    authScheme: { kind: 'bearer' },
    priority: 0,
    timeoutMs: null,
    retryPolicy: null,
    fallbackPolicy: null,
    circuitBreakerPolicy: null,
    headerOverrides: {},
    updatedAt: 1,
    credentials: [
      {
        id: `${target.id}-key`,
        secret: `${target.id}-secret`,
        enabled: true,
        priority: 0,
        updatedAt: 1,
      },
    ],
    modelBindings: [
      {
        id: `${target.id}-binding`,
        gatewayModelId: alias,
        normalizedGatewayModelId: alias,
        upstreamModelId,
        normalizedUpstreamModelId: upstreamModelId,
        endpointTypes: ['chat-completions'],
        features,
        enabled: true,
        source: 'manual',
        contextWindow,
        maxOutputTokens,
      },
    ],
    ...target,
  };
}

/**
 * `provon/deepseek-flash` served by two vendors: DeepSeek official (primary)
 * and Cloudflare AI (fallback) with tighter caps.
 */
export function managedProjectSnapshot(): GatewayProjectRuntimeSnapshot {
  return {
    organizationId: 'operator',
    projectId: 'managed-models',
    enabled: true,
    config: {
      providers: [],
      modelPolicies: [
        {
          id: 'deepseek-flash',
          modelPattern: 'provon/deepseek-flash',
          primary: { provider: 'deepseek', targetId: 'deepseek-official' },
          fallbacks: [{ provider: 'cloudflare', targetId: 'cf-ai' }],
        },
      ],
    },
    observability: { traceCapture: { mode: 'off' } },
    plugins: [],
    usagePolicies: [],
    updatedAt: 1,
    targets: [
      managedVendorTarget({
        id: 'deepseek-official',
        provider: 'deepseek',
        driverId: 'deepseek',
        alias: 'provon/deepseek-flash',
        upstreamModelId: 'deepseek-chat',
        contextWindow: 65536,
        maxOutputTokens: 8192,
        features: ['streaming', 'tool-calling'],
      }),
      managedVendorTarget({
        id: 'cf-ai',
        provider: 'cloudflare',
        driverId: 'cloudflare',
        alias: 'provon/deepseek-flash',
        upstreamModelId: '@cf/deepseek-ai/deepseek-flash',
        contextWindow: 32768,
        maxOutputTokens: 4096,
        features: ['streaming'],
      }),
    ],
  };
}

export const managedProjectCredentials = {
  'deepseek-official-secret': { apiKey: 'sk-deepseek' },
  'cf-ai-secret': { apiKey: 'cf-token' },
};
