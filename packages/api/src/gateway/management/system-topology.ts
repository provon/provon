import type { GatewaySystemTopology } from '@provon/gateway/settings/system-topology';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import type { GatewayCapabilityMatrix } from '@provon/gateway/providers/capabilities';
import type { GatewayProviderCatalog } from '../catalog/types.js';

export function projectGatewaySystemTopology(
  snapshot: GatewayProjectRuntimeSnapshot | null | undefined,
  matrix: GatewayCapabilityMatrix,
  catalog: GatewayProviderCatalog,
): GatewaySystemTopology {
  const configured = new Set(matrix.keys.map((key) => key.provider));
  const ready = new Set(
    matrix.keys
      .filter(
        (key) =>
          key.enabled &&
          (!key.requiresCredential || key.enabledCredentialCount > 0) &&
          key.endpoints.some((endpoint) => !['disabled', 'unsupported'].includes(endpoint.status)),
      )
      .map((key) => key.provider),
  );
  for (const provider of catalog.providers) {
    if (provider.managed) {
      configured.add(provider.value);
      ready.add(provider.value);
    }
  }
  return {
    gatewayEnabled: snapshot?.enabled ?? true,
    guardrailMode: snapshot?.config.guardrails?.mode ?? 'off',
    autoRouterEnabled: snapshot?.config.autoRouter?.enabled === true,
    modelPolicyCount: snapshot?.config.modelPolicies?.length ?? 0,
    configuredProviderCount: configured.size,
    readyProviderCount: ready.size,
    traceCaptureMode: snapshot?.observability.traceCapture?.mode ?? 'off',
  };
}
