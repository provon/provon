import type { GatewaySystemTopology } from '@provon/gateway/settings/system-topology';
import { gatewayAutoRouterEnabled } from '@provon/gateway/settings/schema';
import { guardrailDescriptor } from '@provon/guardrails/catalog';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import type { GatewayCapabilityMatrix } from '@provon/gateway/providers/capabilities';
import type { GatewayProviderCatalog } from '@provon/gateway/catalog-view-types';

/**
 * HTTP topology contract: the neutral gateway facts composed with the
 * guardrails capability fact. Gateway's own {@link GatewaySystemTopology} does
 * not name guardrails; the composition root adds the active flag here.
 */
export interface ProjectSystemTopology extends GatewaySystemTopology {
  /** Whether at least one enabled guardrail rule/plugin is provisioned. */
  guardrailsActive: boolean;
}

export function projectGatewaySystemTopology(
  snapshot: GatewayProjectRuntimeSnapshot | null | undefined,
  matrix: GatewayCapabilityMatrix,
  catalog: GatewayProviderCatalog,
): ProjectSystemTopology {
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
    guardrailsActive: (snapshot?.plugins ?? []).some(
      (plugin) => plugin.enabled !== false && guardrailDescriptor(plugin.id) !== null,
    ),
    autoRouterEnabled: snapshot ? gatewayAutoRouterEnabled(snapshot.config) : false,
    modelPolicyCount: snapshot?.config.modelPolicies?.length ?? 0,
    configuredProviderCount: configured.size,
    readyProviderCount: ready.size,
    traceCaptureMode: snapshot?.observability.traceCapture?.mode ?? 'off',
  };
}
