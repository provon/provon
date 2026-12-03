import type {
  GatewayModelCatalogEntry,
  GatewayModelCategory,
  GatewayProviderOption,
} from '$lib/gateway/provider-catalog';
import { targetBelongsToProviderGroup } from '$lib/gateway/provider-target-grouping';
import { filterGatewayModelPricesForProvider } from '@provon/gateway/models/filters';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type { ModelPrice } from '@provon/model-pricing/types';
import { getPriceValue, providerKeyReady } from './provider-models-view';

export type ModelRoutingStatus = 'ready' | 'needs_key' | 'not_routed';
export type ModelBindingState = 'bound' | 'disabled' | 'unbound';
export type ModelInventoryView = 'routable' | 'attention' | 'all';

export interface ModelInventoryRow {
  key: string;
  modelId: string;
  label: string;
  provider: string;
  providerLabel: string;
  providerIconHref: string;
  category?: GatewayModelCategory;
  catalogModel: GatewayModelCatalogEntry | null;
  priceModel: ModelPrice | null;
  inputPrice: number | null;
  outputPrice: number | null;
  /**
   * Provider id a new custom price must be stored under. Custom endpoints keep
   * their own provider id even though the Workbench lists them under the
   * driver group that created them.
   */
  priceProviderId: string;
  status: ModelRoutingStatus;
  statusLabel: string;
  statusDescription: string;
  bindingState: ModelBindingState;
}

export interface ModelInventoryCounts {
  total: number;
  catalog: number;
  routable: number;
  needsKey: number;
  notRouted: number;
  unpriced: number;
  attention: number;
}

export interface ModelInventoryGroup {
  provider: string;
  providerLabel: string;
  providerIconHref: string;
  rows: ModelInventoryRow[];
}

export interface BuildModelInventoryInput {
  providers: readonly GatewayProviderOption[];
  models: readonly ModelPrice[];
  providerKeys: readonly GatewayProviderKeyManagementRecord[];
}

/**
 * Project-wide model inventory.
 *
 * A model is identified by `provider + model id`, so one row merges the catalog
 * entry, the resolved price, and every key mapping for that model. Every
 * provider contributes its shipped catalog so a project can browse what it
 * could route before a key exists; those rows report `needs_key` until a ready
 * key is connected, and their shipped default price is the effective price
 * until the project overrides it.
 */
export function buildModelInventory(input: BuildModelInventoryInput): ModelInventoryRow[] {
  const rows: ModelInventoryRow[] = [];

  for (const provider of input.providers) {
    const keys = input.providerKeys.filter((key) =>
      targetBelongsToProviderGroup(provider.value, key),
    );
    const prices = filterGatewayModelPricesForProvider(provider.value, input.models);

    const priceByModel = bestPricesByModel(prices);
    const routing = routingContext(provider, keys);
    const identities = modelIdentities(provider, keys, prices);

    for (const identity of identities) {
      const priceModel = priceByModel.get(modelKey(identity.modelId)) ?? null;
      const bindingState = modelBindingState(provider.value, identity.modelId, keys);
      const status = routingStatus(provider, routing, identity.modelId, bindingState);
      rows.push({
        key: `${provider.value}:${modelKey(identity.modelId)}`,
        modelId: identity.modelId,
        label: identity.catalog?.label ?? identity.modelId,
        provider: provider.value,
        providerLabel: provider.label,
        providerIconHref: provider.iconHref,
        category: identity.catalog?.category,
        catalogModel: identity.catalog,
        priceModel,
        inputPrice: priceModel ? getPriceValue(priceModel, 'input') : null,
        outputPrice: priceModel ? getPriceValue(priceModel, 'output') : null,
        priceProviderId: priceModel?.providerId ?? provider.value,
        status: status.status,
        statusLabel: status.label,
        statusDescription: status.description,
        bindingState,
      });
    }
  }

  return rows.sort(
    (left, right) =>
      left.modelId.localeCompare(right.modelId) ||
      left.providerLabel.localeCompare(right.providerLabel),
  );
}

export function modelInventoryCounts(rows: readonly ModelInventoryRow[]): ModelInventoryCounts {
  return {
    total: rows.length,
    catalog: rows.filter((row) => row.catalogModel).length,
    routable: rows.filter((row) => row.status === 'ready').length,
    needsKey: rows.filter((row) => row.status === 'needs_key').length,
    notRouted: rows.filter((row) => row.status === 'not_routed').length,
    // Only routable models can produce cost, so only they have a pricing gap.
    unpriced: rows.filter((row) => row.status === 'ready' && !row.priceModel).length,
    attention: rows.filter(isModelInventoryAttention).length,
  };
}

/**
 * Attention means an actionable gap, not general unavailability:
 * a routable model without a price, or an explicitly mapped model whose
 * mapping is disabled. Catalog models you never mapped are not attention
 * items — that is the normal state of a key restricted to explicit mappings.
 */
export function isModelInventoryAttention(row: ModelInventoryRow): boolean {
  if (row.status === 'ready') return !row.priceModel;
  return row.bindingState === 'disabled';
}

export function filterModelInventoryRows({
  rows,
  search,
  providerFilter,
  view,
}: {
  rows: readonly ModelInventoryRow[];
  search: string;
  providerFilter: string;
  view: ModelInventoryView;
}): ModelInventoryRow[] {
  const query = search.trim().toLowerCase();
  return rows.filter((row) => {
    if (providerFilter !== 'all' && row.provider !== providerFilter) return false;
    if (view === 'routable' && row.status !== 'ready') return false;
    if (view === 'attention' && !isModelInventoryAttention(row)) return false;
    if (!query) return true;
    return `${row.modelId} ${row.label} ${row.providerLabel} ${row.statusLabel}`
      .toLowerCase()
      .includes(query);
  });
}

/** Group a filtered inventory into provider sections, ordered by provider name. */
export function groupModelInventoryRows(rows: readonly ModelInventoryRow[]): ModelInventoryGroup[] {
  const groups = new Map<string, ModelInventoryGroup>();
  for (const row of rows) {
    let group = groups.get(row.provider);
    if (!group) {
      group = {
        provider: row.provider,
        providerLabel: row.providerLabel,
        providerIconHref: row.providerIconHref,
        rows: [],
      };
      groups.set(row.provider, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()].sort((left, right) =>
    left.providerLabel.localeCompare(right.providerLabel),
  );
}

export function modelInventoryProviderOptions(
  rows: readonly ModelInventoryRow[],
): Array<{ value: string; label: string }> {
  const providers = new Map<string, string>();
  for (const row of rows) providers.set(row.provider, row.providerLabel);
  return [...providers.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

export function findModelInventoryRow(
  rows: readonly ModelInventoryRow[],
  provider: string,
  modelId: string,
): ModelInventoryRow | null {
  const normalizedModel = modelKey(stripProviderPrefix(provider, modelId));
  return (
    rows.find((row) => row.provider === provider && modelKey(row.modelId) === normalizedModel) ??
    null
  );
}

export function catalogModelFor(
  provider: GatewayProviderOption | undefined,
  modelId: string,
): GatewayModelCatalogEntry | null {
  if (!provider) return null;
  const normalizedModel = modelKey(stripProviderPrefix(provider.value, modelId));
  return (
    provider.models.find(
      (model) => modelKey(stripProviderPrefix(provider.value, model.id)) === normalizedModel,
    ) ?? null
  );
}

type RoutingContext =
  | { kind: 'managed' }
  | { kind: 'needs_key' }
  | { kind: 'keys'; readyKeys: GatewayProviderKeyManagementRecord[]; allMode: boolean };

function routingContext(
  provider: GatewayProviderOption,
  keys: readonly GatewayProviderKeyManagementRecord[],
): RoutingContext {
  if (provider.managed) return { kind: 'managed' };
  const readyKeys = keys.filter(providerKeyReady);
  if (readyKeys.length === 0) return { kind: 'needs_key' };
  return {
    kind: 'keys',
    readyKeys,
    // Any binding restricts the key; only a key with no bindings accepts every model.
    allMode: readyKeys.some((key) => key.modelBindings.length === 0),
  };
}

function routingStatus(
  provider: GatewayProviderOption,
  routing: RoutingContext,
  modelId: string,
  bindingState: ModelBindingState,
): { status: ModelRoutingStatus; label: string; description: string } {
  if (routing.kind === 'managed') {
    return {
      status: 'ready',
      label: 'Routable',
      description: 'Operator-managed provider; models are always available.',
    };
  }
  if (routing.kind === 'needs_key') {
    return {
      status: 'needs_key',
      label: 'Needs key',
      description: 'Add a ready provider key before routing this model.',
    };
  }
  if (routing.allMode) {
    return {
      status: 'ready',
      label: 'Routable',
      description: 'Routed by a provider key that accepts all model ids.',
    };
  }
  if (bindingState === 'bound') {
    return {
      status: 'ready',
      label: 'Routable',
      description: 'Routed by an explicit key model mapping.',
    };
  }
  if (bindingState === 'disabled') {
    return {
      status: 'not_routed',
      label: 'Not routed',
      description: 'The explicit key model mapping for this model is disabled.',
    };
  }
  return {
    status: 'not_routed',
    label: 'Not routed',
    description:
      'Ready keys only route their explicit model mappings, and none include this model.',
  };
}

function modelBindingState(
  provider: string,
  modelId: string,
  keys: readonly GatewayProviderKeyManagementRecord[],
): ModelBindingState {
  const normalizedModel = modelKey(modelId);
  let mapped = false;
  for (const key of keys) {
    for (const binding of key.modelBindings) {
      if (modelKey(stripProviderPrefix(provider, binding.gatewayModelId)) !== normalizedModel) {
        continue;
      }
      mapped = true;
      if (binding.enabled && providerKeyReady(key)) return 'bound';
    }
  }
  return mapped ? 'disabled' : 'unbound';
}

function modelIdentities(
  provider: GatewayProviderOption,
  keys: readonly GatewayProviderKeyManagementRecord[],
  prices: readonly ModelPrice[],
): Array<{ modelId: string; catalog: GatewayModelCatalogEntry | null }> {
  const identities = new Map<
    string,
    { modelId: string; catalog: GatewayModelCatalogEntry | null }
  >();

  for (const model of provider.models) {
    // Decision catalogs ship provider-namespaced ids (`liquid/d1.2`) while key
    // bindings strip that prefix. Normalize the catalog id too so one model
    // stays one inventory row instead of a catalog row plus a duplicate
    // "custom model" row that can never resolve a price.
    const modelId = stripProviderPrefix(provider.value, model.id);
    identities.set(modelKey(modelId), { modelId, catalog: model });
  }
  for (const price of prices) {
    // The shipped price catalog is metadata for models, not a model inventory:
    // wildcard providers such as OpenRouter would otherwise list every price.
    if (price.source === 'default') continue;
    const identityKey = modelKey(price.modelId);
    if (!identities.has(identityKey)) {
      identities.set(identityKey, { modelId: price.modelId, catalog: null });
    }
  }
  for (const key of keys) {
    for (const binding of key.modelBindings) {
      const modelId = stripProviderPrefix(provider.value, binding.gatewayModelId);
      const identityKey = modelKey(modelId);
      if (!identities.has(identityKey)) {
        identities.set(identityKey, {
          modelId,
          catalog: catalogModelFor(provider, modelId),
        });
      }
    }
  }

  return [...identities.values()];
}

/**
 * Resolve one price per model. A project override or custom definition always
 * wins over the shipped default so the inventory shows the effective price.
 */
function bestPricesByModel(prices: readonly ModelPrice[]): Map<string, ModelPrice> {
  const byModel = new Map<string, ModelPrice>();
  for (const price of prices) {
    const identityKey = modelKey(price.modelId);
    const current = byModel.get(identityKey);
    if (!current || priceRank(price) > priceRank(current)) {
      byModel.set(identityKey, price);
    }
  }
  return byModel;
}

function priceRank(price: ModelPrice): number {
  if (price.source === 'project_custom') return 3;
  if (price.source === 'project_override') return 2;
  return 1;
}

/** Stable comparison key for a model id, tolerating a `provider/` prefix. */
export function modelBindingKey(provider: string, modelId: string): string {
  return modelKey(stripProviderPrefix(provider, modelId));
}

function stripProviderPrefix(provider: string, modelId: string): string {
  const trimmed = modelId.trim().replace(/^~/, '');
  const prefix = `${provider.toLowerCase()}/`;
  return trimmed.toLowerCase().startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
}

function modelKey(modelId: string): string {
  return modelId.trim().replace(/^~/, '').toLowerCase();
}
