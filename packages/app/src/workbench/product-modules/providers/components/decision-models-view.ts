import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';

export type DecisionModelStatus = 'ready' | 'needs-key' | 'disabled';

export type DecisionModelRow = {
  key: string;
  gatewayModelId: string;
  upstreamModelId: string | null;
  label: string;
  description: string | null;
  keyName: string | null;
  status: DecisionModelStatus;
};

type DecisionModelProvider = Pick<GatewayProviderOption, 'value' | 'models'>;

/**
 * Decision models are the product of the provider catalog and the organization's
 * model mappings. A binding supersedes the catalog entry for the same model so
 * the row can report the upstream model and the key that serves it.
 */
export function buildDecisionModelRows(input: {
  provider: DecisionModelProvider;
  keys: readonly GatewayProviderKeyManagementRecord[];
}): DecisionModelRow[] {
  const rows = new Map<string, DecisionModelRow>();
  const hasReadyKey = input.keys.some(providerKeyIsReady);

  for (const model of input.provider.models) {
    rows.set(decisionModelKey(input.provider.value, model.id), {
      key: `catalog:${model.id}`,
      gatewayModelId: model.id,
      upstreamModelId: null,
      label: model.label,
      description: model.description ?? null,
      keyName: null,
      status: hasReadyKey ? 'ready' : 'needs-key',
    });
  }

  for (const key of input.keys) {
    const keyReady = providerKeyIsReady(key);
    for (const binding of key.modelBindings) {
      const dedupeKey = decisionModelKey(input.provider.value, binding.gatewayModelId);
      const existing = rows.get(dedupeKey);
      rows.set(dedupeKey, {
        key: `binding:${binding.id}`,
        gatewayModelId: existing?.gatewayModelId ?? binding.gatewayModelId,
        upstreamModelId: binding.upstreamModelId || null,
        label: existing?.label ?? binding.gatewayModelId,
        description: existing?.description ?? null,
        keyName: key.displayName,
        status: !binding.enabled || !key.enabled ? 'disabled' : keyReady ? 'ready' : 'needs-key',
      });
    }
  }

  return [...rows.values()].sort((left, right) =>
    left.gatewayModelId.localeCompare(right.gatewayModelId),
  );
}

function decisionModelKey(provider: string, gatewayModelId: string): string {
  const normalized = gatewayModelId.trim().toLowerCase();
  const prefix = `${provider.trim().toLowerCase()}/`;
  return normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized;
}

function providerKeyIsReady(key: GatewayProviderKeyManagementRecord): boolean {
  if (!key.enabled) return false;
  // Managed credentials may not be BYOK; a BYOK key needs at least one enabled secret.
  return (
    key.authType !== 'byok' ||
    key.credentials.some((credential) => credential.enabled && credential.hasSecret)
  );
}
