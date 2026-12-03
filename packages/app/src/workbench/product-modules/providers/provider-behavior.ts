import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';

export const routingProviderRequirementCopy =
  'Routing policies need at least one connected provider key.';

export function gatewayProviderHasConnection(
  provider: string,
  keys: readonly GatewayProviderKeyManagementRecord[],
): boolean {
  return keys.some((target) => target.provider === provider);
}

export function providerDetailHasConnection(
  _provider: string,
  keys: readonly GatewayProviderKeyManagementRecord[],
): boolean {
  return keys.length > 0;
}
