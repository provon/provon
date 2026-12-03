import { hashGatewayCredentialFingerprint } from '../providers/key-ids.js';
import type { GatewayProviderSecret } from '../settings/schema.js';
import { findGatewayProviderConfig } from '../settings/schema.js';
import {
  gatewayRequestCapabilityRequirements,
  type GatewayRequestCapabilityRequirements,
} from '../providers/capabilities.js';
import {
  endpointConfigBridgeTarget,
  endpointConfigSupports,
} from '../providers/endpoint-config.js';
import {
  assertAllowedGatewayEndpointConfig,
  assertAllowedGatewayProviderBaseUrl,
  type GatewayBaseUrlPolicy,
} from '../providers/base-url-policy.js';
import {
  defaultGatewayProviderManifestRegistry,
  type GatewayProviderManifestRegistry,
} from '../providers/manifest-registry.js';
import type {
  GatewayProviderKeyRuntimeTargetProjection,
  GatewayProviderCredentialRuntimeProjection,
  GatewayProviderKeyModelBindingRuntimeProjection,
} from '../providers/keys.js';
import type { GatewayTargetStateStore } from './target-state.js';
import type { GatewayResolveInput, GatewayUpstream, GatewayUpstreamResolver } from './types.js';
import { GatewayLoadBalancer } from './load-balance.js';
import { planGatewayUpstreams } from './planner.js';

/** The credential's secret is opaque to Gateway: ciphertext or a secret-binding reference. */
export type GatewayCredentialResolver = (input: {
  credential: GatewayProviderCredentialRuntimeProjection;
  target: GatewayProviderKeyRuntimeTargetProjection;
  requestContext: GatewayResolveInput['requestContext'];
}) => Promise<GatewayProviderSecret | null> | GatewayProviderSecret | null;

export interface GatewaySnapshotUpstreamResolverOptions {
  resolveCredential: GatewayCredentialResolver;
  targetStateStore?: GatewayTargetStateStore;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
  providerRegistry?: GatewayProviderManifestRegistry;
  loadBalancer?: GatewayLoadBalancer;
  includeLiveLoadSignals?: boolean;
  now?: () => number;
}

/** Resolves the same project snapshot regardless of its database or file origin. */
export function createGatewaySnapshotUpstreamResolver(
  options: GatewaySnapshotUpstreamResolverOptions,
): GatewayUpstreamResolver {
  const loadBalancer = options.loadBalancer ?? new GatewayLoadBalancer();
  return async (input) => {
    const snapshot = input.runtimeSnapshot;
    if (
      !snapshot?.enabled ||
      snapshot.organizationId !== input.requestContext.organizationId ||
      snapshot.projectId !== input.requestContext.projectId
    )
      return null;
    if (input.authType && input.authType !== 'byok') return null;
    const providerConfig = findGatewayProviderConfig(snapshot.config, input.provider);
    if (providerConfig?.enabled === false) return null;
    const upstreams = await resolveGatewayTargetUpstreams({
      ...input,
      targets: snapshot.targets,
      options,
    });
    // The attempt builder sorts by routingPriority; persist the planner's rank
    // so scoring and round-robin cannot be undone by the old configured order.
    return planGatewayUpstreams({
      upstreams,
      policy: providerConfig?.routingPolicy ?? snapshot.config.routingPolicy,
      requestBodyText: input.requestBodyText,
      requestMetadata: input.requestMetadata,
      requestModel: input.requirements?.model,
      loadBalancer,
      scope: `${snapshot.projectId}:${input.provider}:target-routing-policy`,
    }).map((upstream, index) => ({ ...upstream, routingPriority: index / 1000 }));
  };
}

export async function resolveGatewayTargetUpstreams(
  input: GatewayResolveInput & {
    targets: readonly GatewayProviderKeyRuntimeTargetProjection[];
    options: GatewaySnapshotUpstreamResolverOptions;
  },
): Promise<GatewayUpstream[]> {
  const registry = input.options.providerRegistry ?? defaultGatewayProviderManifestRegistry;
  const requirements =
    input.requirements ??
    gatewayRequestCapabilityRequirements({
      path: input.path,
      requestBodyText: input.requestBodyText,
    });
  const nowMs = (input.options.now ?? Date.now)();
  const upstreams: GatewayUpstream[] = [];
  for (const target of input.targets) {
    if (
      !target.enabled ||
      target.authType !== 'byok' ||
      target.provider !== input.provider ||
      (input.targetId && target.id !== input.targetId)
    )
      continue;
    const driverId = target.driverId;
    const definition = registry.manifest(driverId);
    if (!definition || (definition.requiresBaseUrl && !target.baseUrl && !target.endpointConfig))
      continue;
    if (
      requirements.endpoint &&
      target.endpointConfig &&
      !endpointConfigSupports(target.endpointConfig, requirements.endpoint)
    )
      continue;
    const bindingRequirements =
      requirements.endpoint && target.endpointConfig
        ? {
            ...requirements,
            endpoint:
              endpointConfigBridgeTarget(target.endpointConfig, requirements.endpoint) ??
              requirements.endpoint,
          }
        : requirements;
    const binding = matchingGatewayModelBinding(
      target.modelBindings,
      requirements.model,
      bindingRequirements,
      input.provider,
    );
    if (binding === false) continue;
    const policy = { ...input.options.baseUrlPolicy, providerRegistry: registry };
    if (target.endpointConfig)
      await assertAllowedGatewayEndpointConfig(driverId, target.endpointConfig, policy);
    else {
      const baseUrl = target.baseUrl ?? definition.defaultBaseUrl;
      if (!baseUrl) continue;
      await assertAllowedGatewayProviderBaseUrl(driverId, baseUrl, policy);
    }
    const anonymous = (target.authScheme ?? definition.authScheme).kind === 'none';
    const credentials = target.credentials.filter((credential) => credential.enabled);
    const candidates =
      anonymous && credentials.length === 0
        ? [
            {
              id: `${target.id}:anonymous`,
              secret: '',
              enabled: true,
              priority: 0,
              updatedAt: target.updatedAt,
            },
          ]
        : credentials;
    // Admission is bounded and completed before any secret is loaded.
    const decisions = new Array<Awaited<
      ReturnType<GatewayTargetStateStore['shouldAttempt']>
    > | null>(candidates.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, candidates.length) }, async () => {
        while (next < candidates.length) {
          const index = next++;
          const credential = candidates[index]!;
          decisions[index] = input.options.targetStateStore
            ? await input.options.targetStateStore.shouldAttempt({
                organizationId: input.requestContext.organizationId,
                projectId: input.requestContext.projectId,
                provider: target.provider,
                targetId: target.id,
                credentialId: credential.id,
                targetUpdatedAt: target.updatedAt,
                credentialUpdatedAt: credential.updatedAt,
                nowMs,
              })
            : null;
        }
      }),
    );
    const resolved = await Promise.all(
      candidates.map(async (credential, index) => {
        const decision = decisions[index] ?? null;
        if (decision && !decision.allowed) return [];
        const secret = anonymous
          ? null
          : await input.options.resolveCredential({
              credential,
              target,
              requestContext: input.requestContext,
            });
        if (!anonymous && !secret?.apiKey) return [];
        const keys = anonymous
          ? ['']
          : [
              ...new Set(
                [secret!.apiKey, ...(secret!.additionalApiKeys ?? [])]
                  .map((key) => key.trim())
                  .filter(Boolean),
              ),
            ];
        return keys.map(
          (apiKey, keyIndex): GatewayUpstream => ({
            provider: target.provider,
            driverId,
            apiKey,
            authType: 'byok',
            ...(target.baseUrl ? { baseUrl: target.baseUrl } : {}),
            ...(target.endpointConfig ? { endpointConfig: target.endpointConfig } : {}),
            ...(target.authScheme ? { authScheme: target.authScheme } : {}),
            ...(target.fallbackPolicy ? { fallbackPolicy: target.fallbackPolicy } : {}),
            ...(target.retryPolicy ? { retryPolicy: target.retryPolicy } : {}),
            ...(target.timeoutMs !== null ? { timeoutMs: target.timeoutMs } : {}),
            ...(target.circuitBreakerPolicy
              ? { circuitBreakerPolicy: target.circuitBreakerPolicy }
              : {}),
            targetId: target.id,
            target: {
              id: target.id,
              displayName: target.displayName,
              provider: target.provider,
              enabled: target.enabled,
              priority: target.priority,
              updatedAt: target.updatedAt,
            },
            ...(!anonymous
              ? {
                  credential: {
                    id: credential.id,
                    fingerprint: hashGatewayCredentialFingerprint(credential.id),
                    enabled: credential.enabled,
                    priority: credential.priority,
                    updatedAt: credential.updatedAt,
                  },
                }
              : {}),
            ...(binding
              ? {
                  modelBinding: {
                    id: binding.id,
                    gatewayModelId: binding.gatewayModelId,
                    upstreamModelId: binding.upstreamModelId,
                    enabled: binding.enabled,
                    source: binding.source,
                    contextWindow: binding.contextWindow,
                    maxOutputTokens: binding.maxOutputTokens,
                  },
                }
              : {}),
            routingPriority:
              target.priority / 1000 + credential.priority / 1_000_000 + keyIndex / 1_000_000_000,
            routingSignals: {
              ...(decision
                ? {
                    availability: decision.availability,
                    healthStatus: decision.snapshot?.healthStatus ?? 'unknown',
                    ...(input.options.includeLiveLoadSignals
                      ? { inFlight: decision.snapshot?.inFlight ?? 0 }
                      : {}),
                    latencyEwmaMs: decision.snapshot?.latencyEwmaMs ?? null,
                    successEwma: decision.snapshot?.successEwma ?? null,
                    runtimeState: decision.snapshot,
                  }
                : {}),
              ...(input.runtimeHints?.budgetHeadroom != null
                ? { budgetHeadroom: input.runtimeHints.budgetHeadroom }
                : {}),
            },
            headers: { ...target.headerOverrides, ...(secret?.headers ?? {}) },
          }),
        );
      }),
    );
    upstreams.push(...resolved.flat());
  }
  return upstreams.sort((a, b) => (a.routingPriority ?? 0) - (b.routingPriority ?? 0));
}

export function gatewayModelBindingSupports(
  binding: GatewayProviderKeyModelBindingRuntimeProjection,
  requirements: GatewayRequestCapabilityRequirements,
): boolean {
  return (
    binding.enabled &&
    (!requirements.endpoint ||
      binding.endpointTypes.length === 0 ||
      binding.endpointTypes.includes(requirements.endpoint)) &&
    (binding.features.length === 0 ||
      requirements.features.every((feature) => binding.features.includes(feature)))
  );
}

function matchingGatewayModelBinding(
  bindings: readonly GatewayProviderKeyModelBindingRuntimeProjection[],
  model: string | null,
  requirements: GatewayRequestCapabilityRequirements,
  provider?: string,
): GatewayProviderKeyModelBindingRuntimeProjection | null | false {
  // No bindings means an unrestricted BYOK endpoint. Explicitly disabled bindings do not broaden it.
  if (bindings.length === 0) return null;
  const supported = bindings.filter((binding) =>
    gatewayModelBindingSupports(binding, requirements),
  );
  if (!model) return supported.length > 0 ? null : false;
  const normalized = model.trim().toLowerCase();
  // The request reference shape strips the provider prefix from `model`, while
  // provider-owned model bindings (decision models, namespaced ids) keep the
  // full `provider/model` gateway id. Match both shapes.
  const candidates = new Set([normalized, normalized.slice(normalized.indexOf('/') + 1)]);
  if (provider?.trim()) candidates.add(`${provider.trim().toLowerCase()}/${normalized}`);
  return (
    supported.find(
      (binding) =>
        candidates.has(binding.gatewayModelId.trim().toLowerCase()) ||
        candidates.has(binding.normalizedGatewayModelId.trim().toLowerCase()),
    ) ?? false
  );
}
