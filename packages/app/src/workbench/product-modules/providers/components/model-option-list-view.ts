import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import { findModelInventoryRow, type ModelInventoryRow } from './models-inventory-view';

/**
 * Filter runnable model rows by any visible identifier: display label,
 * gateway value (`provider/model`), raw model id, or provider name.
 * An empty query returns a copy in original order.
 */
export function filterModelOptions(
  options: readonly GatewayModelOption[],
  query: string,
): GatewayModelOption[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...options];
  return options.filter((option) =>
    [option.modelLabel, option.value, option.model, option.providerLabel, option.provider].some(
      (field) => field?.toLowerCase().includes(normalized),
    ),
  );
}

export type ModelSortMode =
  | 'default'
  | 'name-asc'
  | 'name-desc'
  | 'price-asc'
  | 'price-desc'
  | 'provider-asc';

export const MODEL_SORT_OPTIONS: ReadonlyArray<{
  value: ModelSortMode;
  label: string;
}> = [
  { value: 'default', label: 'Default order' },
  { value: 'name-asc', label: 'Name A–Z' },
  { value: 'name-desc', label: 'Name Z–A' },
  { value: 'price-asc', label: 'Price: low to high' },
  { value: 'price-desc', label: 'Price: high to low' },
  { value: 'provider-asc', label: 'Provider A–Z' },
];

/**
 * Sort model rows deterministically. Price uses the resolved input price and
 * falls back to output price; unpriced models always sort last. Equal primary
 * keys break by display name and then original order to avoid unstable jumps.
 */
export function sortModelOptions(
  options: readonly GatewayModelOption[],
  mode: ModelSortMode,
  inventoryRows?: readonly ModelInventoryRow[],
): GatewayModelOption[] {
  if (mode === 'default') return [...options];

  const indexed = options.map((option, index) => ({ option, index }));
  const nameOf = (option: GatewayModelOption): string =>
    (option.modelLabel ?? option.value).trim().toLowerCase();
  const providerOf = (option: GatewayModelOption): string =>
    (option.providerLabel ?? option.provider).trim().toLowerCase();
  const priceOf = (option: GatewayModelOption): number | null => {
    const row = inventoryRows
      ? findModelInventoryRow(inventoryRows, option.provider, option.value)
      : null;
    return row?.inputPrice ?? row?.outputPrice ?? null;
  };

  indexed.sort((left, right) => {
    let comparison = 0;
    let descending = false;

    switch (mode) {
      case 'name-asc':
        comparison = compareText(nameOf(left.option), nameOf(right.option));
        break;
      case 'name-desc':
        comparison = compareText(nameOf(left.option), nameOf(right.option));
        descending = true;
        break;
      case 'provider-asc':
        comparison =
          compareText(providerOf(left.option), providerOf(right.option)) ||
          compareText(nameOf(left.option), nameOf(right.option));
        break;
      case 'price-asc':
      case 'price-desc': {
        const leftPrice = priceOf(left.option);
        const rightPrice = priceOf(right.option);
        if (leftPrice === null || rightPrice === null) {
          if (leftPrice === null && rightPrice === null) comparison = 0;
          else comparison = leftPrice === null ? 1 : -1;
          // Missing prices always sink to the bottom in both directions.
          descending = false;
        } else {
          comparison = leftPrice - rightPrice;
          descending = mode === 'price-desc';
        }
        if (comparison === 0) {
          comparison = compareText(nameOf(left.option), nameOf(right.option));
        }
        break;
      }
    }

    if (comparison !== 0) return descending ? -comparison : comparison;
    return left.index - right.index;
  });

  return indexed.map((entry) => entry.option);
}

function compareText(left: string, right: string): number {
  return left.localeCompare(right, undefined, { sensitivity: 'base' });
}
