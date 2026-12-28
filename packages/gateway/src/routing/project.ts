import { GatewayLoadBalancer } from './load-balance.js';
import { planGatewayUpstreams } from './planner.js';
import { gatewayModelBindingSupports } from './targets.js';
import { gatewayRequestCapabilityRequirements } from '../providers/capabilities.js';
import { gatewayAutoRouterEnabled } from '../settings/schema.js';
import { matchGatewayModelPolicyRule, expandGatewayModelPolicyRule } from './model-policy.js';
import type { GatewayProviderKeyRuntimeTargetProjection } from '../providers/keys.js';
import type {
  GatewayRoutingResolver,
  GatewayRoutingResolverInput,
  GatewayRoutingTarget,
} from './resolve.js';
import type { GatewayAutoRouterConfig, GatewayUpstream } from './types.js';

export function createGatewaySnapshotRoutingResolver(
  options: { loadBalancer?: GatewayLoadBalancer } = {},
): GatewayRoutingResolver {
  const loadBalancer = options.loadBalancer ?? new GatewayLoadBalancer();
  return (input) => {
    const snapshot = input.runtimeSnapshot;
    if (
      !snapshot?.enabled ||
      snapshot.organizationId !== input.requestContext.organizationId ||
      snapshot.projectId !== input.requestContext.projectId
    )
      return [];
    if (isAutoRouterReference(input.reference.raw)) {
      if (!gatewayAutoRouterEnabled(snapshot.config)) return [];
      return resolveGatewayAutoRouterTargets({
        ...input,
        targets: snapshot.targets,
        config: snapshot.config.autoRouter ?? { enabled: true },
        loadBalancer,
      });
    }
    const requestedModel = input.reference.raw?.trim() || input.reference.model;
    const rule = matchGatewayModelPolicyRule(snapshot.config.modelPolicies, requestedModel);
    return rule ? expandGatewayModelPolicyRule(rule, requestedModel) : null;
  };
}

export function isAutoRouterReference(raw: string | undefined): boolean {
  return (raw ?? '').trim().toLowerCase() === 'auto';
}

export function resolveGatewayAutoRouterTargets(
  input: GatewayRoutingResolverInput & {
    targets: readonly GatewayProviderKeyRuntimeTargetProjection[];
    config: GatewayAutoRouterConfig;
    loadBalancer: GatewayLoadBalancer;
  },
): GatewayRoutingTarget[] {
  const candidates: Array<{ upstream: GatewayUpstream; route: GatewayRoutingTarget }> = [];
  const seen = new Set<string>();
  const patterns = (input.config.allowedModels ?? []).map((model) => model.trim().toLowerCase());
  const requirements =
    input.requirements ??
    gatewayRequestCapabilityRequirements({
      path: input.path,
      requestBodyText: input.requestBodyText,
    });
  for (const target of input.targets) {
    if (
      !target.enabled ||
      target.authType !== 'byok' ||
      (!target.credentials.some((credential) => credential.enabled) &&
        target.authScheme?.kind !== 'none')
    )
      continue;
    for (const binding of target.modelBindings) {
      if (!gatewayModelBindingSupports(binding, requirements)) continue;
      const gatewayModelId = binding.gatewayModelId.trim();
      const upstreamModelId = binding.upstreamModelId.trim();
      if (!gatewayModelId || !upstreamModelId) continue;
      const values = [
        gatewayModelId,
        upstreamModelId,
        `${target.provider}/${gatewayModelId}`,
        `${target.provider}/${upstreamModelId}`,
      ];
      if (
        patterns.length > 0 &&
        !patterns.some((pattern) => values.some((value) => wildcardMatch(pattern, value)))
      )
        continue;
      const key = [target.provider, target.id, gatewayModelId, upstreamModelId].join(':');
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        route: {
          provider: target.provider,
          authType: 'byok',
          targetId: target.id,
          gatewayModelId,
          upstreamModelId,
        },
        upstream: {
          provider: target.provider,
          driverId: target.driverId,
          authType: 'byok',
          apiKey: '',
          targetId: target.id,
          modelBinding: {
            id: binding.id,
            gatewayModelId,
            upstreamModelId,
            enabled: binding.enabled,
            source: binding.source,
            contextWindow: binding.contextWindow,
            maxOutputTokens: binding.maxOutputTokens,
          },
          target: {
            id: target.id,
            provider: target.provider,
            displayName: target.displayName,
            enabled: target.enabled,
            priority: target.priority,
            updatedAt: target.updatedAt,
          },
          routingPriority: target.priority / 1000,
        },
      });
    }
  }
  const byUpstream = new Map(candidates.map((candidate) => [candidate.upstream, candidate.route]));
  const costWeight = Math.max(0, Math.min(input.config.qualityCostTradeoff ?? 5, 10)) / 10;
  const qualityWeight = 1 - costWeight;
  return planGatewayUpstreams({
    upstreams: candidates.map((candidate) => candidate.upstream),
    policy: {
      filters: { health: { excludeUnavailable: true } },
      scorer: {
        strategy: 'balanced',
        weights: {
          priority: qualityWeight * 0.3,
          latency: qualityWeight * 0.3,
          health: qualityWeight * 0.25,
          cost: costWeight,
        },
      },
      tieBreaker: 'round-robin',
    },
    requestBodyText: input.requestBodyText,
    requestModel: null,
    loadBalancer: input.loadBalancer,
    scope: `${input.requestContext.projectId}:auto-router`,
  }).flatMap((upstream) => {
    const route = byUpstream.get(upstream);
    return route ? [route] : [];
  });
}

function wildcardMatch(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}
