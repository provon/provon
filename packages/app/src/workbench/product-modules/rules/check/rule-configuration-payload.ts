import { AUTO_ROUTER_MODEL, normalizeAutoModelRef } from '$lib/gateway/provider-catalog';

/**
 * Build the `reviewModel` field for an update-rule-configuration payload.
 * `null` routes through Auto Router: an empty or `auto` picker value is stored
 * as null, and a concrete route is trimmed.
 */
export function resolveReviewModelUpdate(input: { reviewModel: string }): string | null {
  const model = normalizeAutoModelRef(input.reviewModel);
  return model === AUTO_ROUTER_MODEL ? null : model;
}
