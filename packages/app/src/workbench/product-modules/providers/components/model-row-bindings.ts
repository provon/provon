import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type { GatewayProviderFeature } from '@provon/gateway/providers/types';
import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import { targetBelongsToProviderGroup } from '$lib/gateway/provider-target-grouping';
import { modelBindingKey } from './models-inventory-view';

export interface ModelBindingTarget {
  keyId: string;
  keyName: string;
  bindingId: string;
  gatewayModelId: string;
  upstreamModelId: string | null;
  endpointTypes: readonly string[];
  features: readonly GatewayProviderFeature[];
  enabled: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
}

/**
 * Resolve every explicit key binding that backs a runnable manifest row.
 * A model can be mapped on several keys (e.g. primary + backup pools), so the
 * row actions keep all targets and let the dialog choose one. Catalog/All-mode
 * rows without explicit bindings resolve to an empty list.
 */
export function findModelBindingTargets(
  keys: readonly GatewayProviderKeyManagementRecord[],
  option: GatewayModelOption,
): ModelBindingTarget[] {
  const wanted = modelBindingKey(option.provider, option.value);
  const targets: ModelBindingTarget[] = [];

  for (const key of keys) {
    if (!targetBelongsToProviderGroup(option.provider, key)) continue;
    for (const binding of key.modelBindings) {
      if (modelBindingKey(option.provider, binding.gatewayModelId) !== wanted) continue;
      targets.push({
        keyId: key.id,
        keyName: key.displayName,
        bindingId: binding.id,
        gatewayModelId: binding.gatewayModelId,
        upstreamModelId: binding.upstreamModelId ?? null,
        endpointTypes: [...binding.endpointTypes],
        features: [...binding.features],
        enabled: binding.enabled,
        contextWindow: binding.contextWindow ?? null,
        maxOutputTokens: binding.maxOutputTokens ?? null,
      });
    }
  }

  return targets;
}
