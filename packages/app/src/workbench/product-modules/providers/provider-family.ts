import { modelFamilyEndpointTypes } from '@provon/gateway/providers/model-endpoint-scope';
import type { GatewayProviderEndpoint } from '@provon/gateway/providers/types';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';

/** Provider families the Workbench presents as separate inventories. */
export type GatewayProviderFamily = 'chat' | 'decision';

type ProviderCapabilityShape = Pick<
  GatewayProviderOption,
  'endpoints' | 'driverId' | 'providerKind'
>;

type ProviderKeyShape = Pick<
  GatewayProviderKeyManagementRecord,
  'provider' | 'driverId' | 'providerKind'
>;

const DECISION_ENDPOINT: GatewayProviderEndpoint = 'decisions';

/**
 * A provider's family is derived from the endpoint families its driver can
 * serve, not from its id. Decision-only drivers expose `decisions` alone;
 * everything else belongs to the chat/multimodal inventory. A provider that
 * serves both appears in both inventories.
 */
export function providerFamilies(
  provider: ProviderCapabilityShape,
): readonly GatewayProviderFamily[] {
  const endpoints = provider.endpoints ?? [];
  if (endpoints.length === 0) {
    return [provider.driverId === 'systemone' ? 'decision' : 'chat'];
  }
  const families = new Set<GatewayProviderFamily>();
  if (endpoints.some((endpoint) => endpoint !== DECISION_ENDPOINT)) families.add('chat');
  if (endpoints.includes(DECISION_ENDPOINT)) families.add('decision');
  return families.size > 0 ? [...families] : ['chat'];
}

export function providerBelongsToFamily(
  provider: ProviderCapabilityShape,
  family: GatewayProviderFamily,
): boolean {
  return providerFamilies(provider).includes(family);
}

/**
 * The canonical endpoint scope for a model added from a family inventory,
 * narrowed to endpoint families the provider driver can serve. An explicit
 * scope is required: an empty endpoint list is the advanced "all endpoints"
 * wildcard and must not be produced by the quick add form.
 */
export function familyEndpointTypes(
  family: GatewayProviderFamily,
  supportedEndpoints?: readonly GatewayProviderEndpoint[] | null,
): GatewayProviderEndpoint[] {
  return modelFamilyEndpointTypes(family, supportedEndpoints);
}

/** Switch tab labels; null/undefined keeps the bare family name. */
export function familySwitchLabels(
  chatModelCount: number | null | undefined,
  decisionModelCount: number | null | undefined,
): Record<GatewayProviderFamily, string> {
  return {
    chat: chatModelCount == null ? 'Chat' : `Chat ${chatModelCount}`,
    decision: decisionModelCount == null ? 'Decision' : `Decision ${decisionModelCount}`,
  };
}

export function providerIsDecisionOnly(provider: ProviderCapabilityShape): boolean {
  const families = providerFamilies(provider);
  return families.length === 1 && families[0] === 'decision';
}

/**
 * Keys carry the provider id they were created under. When the catalog no
 * longer has that option, fall back to the driver so decision keys never leak
 * into the chat inventory.
 */
export function providerKeyBelongsToFamily(
  key: ProviderKeyShape,
  provider: ProviderCapabilityShape | undefined,
  family: GatewayProviderFamily,
): boolean {
  const families: readonly GatewayProviderFamily[] = provider
    ? providerFamilies(provider)
    : [key.driverId === 'systemone' ? 'decision' : 'chat'];
  return families.includes(family);
}
