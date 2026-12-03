import type { GatewayProviderKeyRuntimeTargetProjection } from '../providers/keys.js';
/** Match a configured model reference against enabled Gateway bindings. */
export function modelContextWindow(
  targets: readonly GatewayProviderKeyRuntimeTargetProjection[],
  model: string,
): number | null {
  const reference = model.trim();
  const normalized = reference.toLowerCase();
  for (const target of targets)
    for (const binding of target.modelBindings) {
      if (
        binding.enabled &&
        (binding.gatewayModelId === reference || binding.normalizedGatewayModelId === normalized) &&
        typeof binding.contextWindow === 'number' &&
        binding.contextWindow > 0
      )
        return binding.contextWindow;
    }
  return null;
}
