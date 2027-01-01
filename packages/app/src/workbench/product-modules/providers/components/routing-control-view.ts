import type { GatewayProviderEndpoint } from '@provon/gateway/providers/types';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';

/**
 * Routing targets are endpoint-agnostic: one organization-wide policy tree serves
 * every gateway endpoint. The capability label only tells the operator which
 * endpoint families a target's bindings can actually serve; the resolver
 * enforces the same constraint per request.
 */
export type RoutingTargetCapability = 'chat' | 'decision' | 'both' | 'any';

export interface RoutingTargetOption {
  value: string;
  provider: string;
  targetId?: string;
  label: string;
  caption: string;
  ready: boolean;
  /** Gateway model ids the target binds; used to keep fallbacks same-model. */
  gatewayModelIds: string[];
  /** Endpoint families the target's enabled bindings support. */
  capability: RoutingTargetCapability;
}

/**
 * Classify a binding's endpoint types. Mirrors `providerFamilies`: anything
 * that is not the native `decisions` endpoint belongs to the chat family.
 * An empty list means an unrestricted binding (All mode), which the resolver
 * treats as supporting every endpoint.
 */
export function routingTargetCapability(
  endpointTypes: readonly GatewayProviderEndpoint[],
): RoutingTargetCapability {
  const hasDecision = endpointTypes.includes('decisions');
  const hasChat = endpointTypes.some((endpoint) => endpoint !== 'decisions');
  if (hasDecision && hasChat) return 'both';
  if (hasDecision) return 'decision';
  if (hasChat) return 'chat';
  return 'any';
}

export function routingTargetCapabilityLabel(capability: RoutingTargetCapability): string {
  switch (capability) {
    case 'decision':
      return 'Decision';
    case 'both':
      return 'Chat · Decision';
    case 'any':
      return 'Any endpoint';
    case 'chat':
    default:
      return 'Chat';
  }
}

function enabledBindings(key: GatewayProviderKeyManagementRecord) {
  return key.modelBindings.filter((binding) => binding.enabled);
}

function gatewayModelIdsOf(bindings: readonly { gatewayModelId: string }[]): string[] {
  return bindings.map((binding) => binding.gatewayModelId.trim()).filter(Boolean);
}

function endpointTypesOf(
  bindings: readonly { endpointTypes?: readonly GatewayProviderEndpoint[] }[],
): GatewayProviderEndpoint[] {
  return [...new Set(bindings.flatMap((binding) => binding.endpointTypes ?? []))];
}

/**
 * Build the routing target list from provider keys: one explicit key target
 * per enabled key plus one provider-default fallback per provider that has
 * an enabled key. The order and shape match the former in-component builder.
 */
export function buildRoutingTargetOptions(input: {
  keys: readonly GatewayProviderKeyManagementRecord[];
  providerLabels: ReadonlyMap<string, string>;
}): RoutingTargetOption[] {
  const options: RoutingTargetOption[] = [];

  for (const key of input.keys) {
    if (!key.enabled) continue;
    const bindings = enabledBindings(key);
    const models = gatewayModelIdsOf(bindings);
    const providerLabel = input.providerLabels.get(key.provider) ?? key.provider;
    const ready = key.credentials.some((credential) => credential.enabled);
    options.push({
      value: `target:${key.id}`,
      provider: key.provider,
      targetId: key.id,
      label: key.displayName || providerLabel,
      caption: `${providerLabel}${models.length > 0 ? ` · ${models.length} models` : ' · no model list'}`,
      ready,
      gatewayModelIds: models,
      capability: routingTargetCapability(endpointTypesOf(bindings)),
    });
  }

  // Provider defaults follow catalog order, then any orphan provider ids that
  // only exist on stored keys.
  const providerOrder = [
    ...input.providerLabels.keys(),
    ...new Set(input.keys.map((key) => key.provider)).values(),
  ];
  const providers = [...new Set(providerOrder)];
  for (const provider of providers) {
    const keys = input.keys.filter((key) => key.enabled && key.provider === provider);
    if (keys.length === 0) continue;
    const bindings = keys.flatMap(enabledBindings);
    const providerLabel = input.providerLabels.get(provider) ?? provider;
    options.push({
      value: `provider:${provider}`,
      provider,
      label: `${providerLabel} default`,
      caption: 'Provider-level fallback',
      ready: true,
      gatewayModelIds: gatewayModelIdsOf(bindings),
      capability: routingTargetCapability(endpointTypesOf(bindings)),
    });
  }

  return options;
}

/** Mirrors the gateway resolver: compare the id and its provider-prefix suffix. */
export function gatewayModelIdMatches(candidate: string, modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  const accepted = new Set([normalized, normalized.slice(normalized.indexOf('/') + 1)]);
  return accepted.has(candidate.trim().toLowerCase());
}
