import type { ModelPrice } from '@provon/model-pricing/types';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type {
  GatewayProviderEndpoint,
  GatewayProviderFeature,
} from '@provon/gateway/providers/types';
import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
import { targetBelongsToProviderGroup } from '$lib/gateway/provider-target-grouping';
import { familyEndpointTypes, type GatewayProviderFamily } from '../provider-family';
import { modelBindingKey, type ModelInventoryRow } from './models-inventory-view';
import { pricePerMillionValue, providerKeyReady } from './provider-models-view';
import type { ModelBindingTarget } from './model-row-bindings';

/** Five price inputs rendered by ModelPriceFields, stored as dollar-per-1M strings. */
export interface ModelPriceDraft {
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
  reasoning: string;
}

export const EMPTY_PRICE_DRAFT: ModelPriceDraft = {
  input: '',
  output: '',
  cacheRead: '',
  cacheWrite: '',
  reasoning: '',
};

const PRICE_DRAFT_KEYS = [
  ['input', 'input'],
  ['output', 'output'],
  ['cacheRead', 'cache_read_input'],
  ['cacheWrite', 'cache_creation_input'],
  ['reasoning', 'output_reasoning'],
] as const;

/** Prefill the editor from an effective price model (values are per-token). */
export function priceDraftFromModel(price: ModelPrice | null | undefined): ModelPriceDraft {
  if (!price) return { ...EMPTY_PRICE_DRAFT };
  return {
    input: pricePerMillionValue(price, 'input'),
    output: pricePerMillionValue(price, 'output'),
    cacheRead: pricePerMillionValue(price, 'cache_read_input'),
    cacheWrite: pricePerMillionValue(price, 'cache_creation_input'),
    reasoning: pricePerMillionValue(price, 'output_reasoning'),
  };
}

export function priceDraftHasValue(draft: ModelPriceDraft): boolean {
  return PRICE_DRAFT_KEYS.some(([draftKey]) => draft[draftKey].trim() !== '');
}

/**
 * Convert dollar-per-1M-token input strings to the per-token prices the API
 * stores. Throws on negative/non-finite input; empty fields are omitted.
 */
export function parseModelPriceDraft(draft: ModelPriceDraft): Record<string, number> {
  const prices: Record<string, number> = {};
  for (const [draftKey, priceKey] of PRICE_DRAFT_KEYS) {
    const text = draft[draftKey].trim();
    if (!text) continue;
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error('Prices must be non-negative numbers');
    }
    prices[priceKey] = parsed / 1_000_000;
  }
  return prices;
}

export type ModelRoutingMode = 'managed' | 'needs-key' | 'automatic' | 'explicit';

export interface ModelRoutingKeyGroups {
  providerKeys: readonly GatewayProviderKeyManagementRecord[];
  readyKeys: readonly GatewayProviderKeyManagementRecord[];
  /** Ready keys without explicit bindings: every catalog model is effective. */
  automaticKeys: readonly GatewayProviderKeyManagementRecord[];
  /** Ready keys with explicit bindings: only mapped models route. */
  explicitKeys: readonly GatewayProviderKeyManagementRecord[];
}

export function routingKeyGroups(
  providerValue: string,
  keys: readonly GatewayProviderKeyManagementRecord[],
): ModelRoutingKeyGroups {
  const providerKeys = keys.filter((key) => targetBelongsToProviderGroup(providerValue, key));
  const readyKeys = providerKeys.filter(providerKeyReady);
  return {
    providerKeys,
    readyKeys,
    automaticKeys: readyKeys.filter((key) => key.modelBindings.length === 0),
    explicitKeys: readyKeys.filter((key) => key.modelBindings.length > 0),
  };
}

export function resolveModelRoutingMode(
  provider: GatewayProviderOption | null | undefined,
  groups: ModelRoutingKeyGroups,
): ModelRoutingMode {
  if (provider?.managed) return 'managed';
  if (groups.readyKeys.length === 0) return 'needs-key';
  if (groups.automaticKeys.length > 0) return 'automatic';
  return 'explicit';
}

/** Whether a key already has an enabled binding for the gateway model id. */
export function keyBindsModel(
  key: GatewayProviderKeyManagementRecord,
  providerValue: string,
  modelId: string,
): boolean {
  if (!modelId) return false;
  const target = modelBindingKey(providerValue, modelId);
  return key.modelBindings.some(
    (binding) =>
      binding.enabled && modelBindingKey(providerValue, binding.gatewayModelId) === target,
  );
}

/** One key row in the unified routing editor. */
export interface ModelKeyDraft {
  keyId: string;
  keyName: string;
  /** Existing binding id; null when this row would create a binding. */
  bindingId: string | null;
  selected: boolean;
  upstreamModelId: string;
  enabled: boolean;
  /** Existing scope is preserved on edit; new bindings derive a canonical scope. */
  endpointTypes: GatewayProviderEndpoint[];
  features: GatewayProviderFeature[];
  contextWindow: number | null;
  maxOutputTokens: number | null;
  ready: boolean;
}

function draftFromKey(
  key: GatewayProviderKeyManagementRecord,
  target?: ModelBindingTarget,
  selected = false,
): ModelKeyDraft {
  return {
    keyId: key.id,
    keyName: key.displayName,
    bindingId: target?.bindingId ?? null,
    selected: target ? true : selected,
    upstreamModelId: target?.upstreamModelId ?? '',
    enabled: target?.enabled ?? true,
    endpointTypes: [...(target?.endpointTypes ?? [])] as GatewayProviderEndpoint[],
    features: [...(target?.features ?? [])],
    contextWindow: target?.contextWindow ?? null,
    maxOutputTokens: target?.maxOutputTokens ?? null,
    ready: providerKeyReady(key),
  };
}

/**
 * Create-mode rows: ready Specific-mode keys that do not already bind the
 * model. All-mode keys are excluded because adding one explicit binding would
 * collapse the key to Specific mode and hide its catalog models.
 */
export function buildCreateKeyDrafts(
  providerValue: string,
  modelId: string,
  keys: readonly GatewayProviderKeyManagementRecord[],
  selectFirst = true,
): ModelKeyDraft[] {
  const groups = routingKeyGroups(providerValue, keys);
  return groups.explicitKeys
    .filter((key) => !keyBindsModel(key, providerValue, modelId))
    .map((key, index) => draftFromKey(key, undefined, selectFirst && index === 0));
}

/**
 * Edit-mode rows: every key currently binding the model (including disabled
 * keys) plus ready Specific-mode keys that could additionally bind it.
 */
export function buildEditKeyDrafts(
  providerValue: string,
  keys: readonly GatewayProviderKeyManagementRecord[],
  targets: readonly ModelBindingTarget[],
): ModelKeyDraft[] {
  const groups = routingKeyGroups(providerValue, keys);
  const byId = new Map(groups.providerKeys.map((key) => [key.id, key]));
  const drafts: ModelKeyDraft[] = [];
  const seen = new Set<string>();

  for (const target of targets) {
    const key = byId.get(target.keyId);
    if (!key || seen.has(key.id)) continue;
    seen.add(key.id);
    drafts.push(draftFromKey(key, target));
  }

  for (const key of groups.explicitKeys) {
    if (seen.has(key.id)) continue;
    seen.add(key.id);
    drafts.push(draftFromKey(key));
  }

  return drafts;
}

export interface ModelBindingWrite {
  keyId: string;
  bindingId?: string;
  gatewayModelId: string;
  upstreamModelId?: string;
  endpointTypes: GatewayProviderEndpoint[];
  features?: GatewayProviderFeature[];
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  enabled: boolean;
}

export interface ModelBindingDelete {
  keyId: string;
  bindingId: string;
}

/**
 * Turn the draft rows into writes/deletes. Existing bindings keep their stored
 * scope and advanced fields; new bindings receive the family scope intersected
 * with the provider driver capabilities.
 */
export function resolveBindingWrites(input: {
  drafts: readonly ModelKeyDraft[];
  gatewayModelId: string;
  family: GatewayProviderFamily;
  supportedEndpoints?: readonly GatewayProviderEndpoint[] | null;
}): { writes: ModelBindingWrite[]; deletes: ModelBindingDelete[] } {
  const { drafts, gatewayModelId, family, supportedEndpoints } = input;
  const canonicalEndpoints = familyEndpointTypes(family, supportedEndpoints);
  const writes: ModelBindingWrite[] = [];
  const deletes: ModelBindingDelete[] = [];

  for (const draft of drafts) {
    if (!draft.selected) {
      if (draft.bindingId) deletes.push({ keyId: draft.keyId, bindingId: draft.bindingId });
      continue;
    }
    const upstreamModelId = draft.upstreamModelId.trim() || undefined;
    if (draft.bindingId) {
      writes.push({
        keyId: draft.keyId,
        bindingId: draft.bindingId,
        gatewayModelId,
        upstreamModelId,
        endpointTypes: draft.endpointTypes,
        features: draft.features.length > 0 ? [...draft.features] : undefined,
        contextWindow: draft.contextWindow,
        maxOutputTokens: draft.maxOutputTokens,
        enabled: draft.enabled,
      });
    } else {
      writes.push({
        keyId: draft.keyId,
        gatewayModelId,
        upstreamModelId,
        endpointTypes: [...canonicalEndpoints],
        enabled: draft.enabled,
      });
    }
  }

  return { writes, deletes };
}

/** Find the inventory row matching a provider/model pair. */
export function findInventoryRowForModel(
  rows: readonly ModelInventoryRow[],
  providerValue: string,
  modelId: string,
): ModelInventoryRow | null {
  const wanted = modelBindingKey(providerValue, modelId);
  return rows.find((row) => modelBindingKey(row.provider, row.modelId) === wanted) ?? null;
}
