import type {
  GatewayModelOption,
  GatewayModelSelectionStatus,
} from '$lib/gateway/provider-catalog';

const STATUS_RANK: Record<GatewayModelSelectionStatus, number> = {
  ready: 0,
  'custom-required': 1,
  'needs-setup': 2,
  unsupported: 3,
};

/**
 * Review model picker options.
 *
 * The findings reviewer accepts a text model (chat completions + json-mode) or
 * a decision model (typed /decisions questions), so the picker merges both
 * selection manifests. One route keeps a single option: the better-status entry
 * wins, and on a tie the chat entry is kept because the reviewer then runs the
 * chat prompt.
 */
export function mergeReviewModelOptions(
  chatOptions: readonly GatewayModelOption[],
  decisionOptions: readonly GatewayModelOption[],
): GatewayModelOption[] {
  const merged = new Map<string, GatewayModelOption>();
  for (const option of [...chatOptions, ...decisionOptions]) {
    const key = option.value.toLowerCase();
    const existing = merged.get(key);
    if (!existing || rank(option) < rank(existing)) merged.set(key, option);
  }
  return [...merged.values()];
}

function rank(option: GatewayModelOption): number {
  return option.status ? STATUS_RANK[option.status] : STATUS_RANK.ready;
}
