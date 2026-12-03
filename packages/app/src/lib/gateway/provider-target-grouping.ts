import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';

export function targetBelongsToProviderGroup(
  providerId: string,
  target: Pick<GatewayProviderKeyManagementRecord, 'provider' | 'driverId' | 'providerKind'>,
): boolean {
  if (target.provider === providerId) return true;
  return target.providerKind === 'custom' && target.driverId === providerId;
}
