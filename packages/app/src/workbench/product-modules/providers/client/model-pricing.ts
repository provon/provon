import type { ApiClient } from '$lib/api/client';
import type { ModelMatch, ModelPrice, PricingTier } from '@provon/model-pricing/types';

export function listModelPrices(client: ApiClient): Promise<{ models: ModelPrice[] }> {
  return client.get<{ models: ModelPrice[] }>('/model-prices');
}

export function matchModelPrice(
  client: ApiClient,
  params: { model: string; providerId?: string | null },
): Promise<{ match: ModelMatch | null }> {
  return client.get<{ match: ModelMatch | null }>('/model-price-matches', {
    model: params.model,
    providerId: params.providerId,
  });
}

export interface UpsertModelPriceInput {
  providerId: string | null;
  modelId: string;
  pricingTiers: PricingTier[];
  baseModelPriceId?: string | null;
}

export function createModelPrice(
  client: ApiClient,
  input: UpsertModelPriceInput,
): Promise<{ model: ModelPrice }> {
  return client.post<{ model: ModelPrice }>('/model-prices', input);
}

export function updateModelPrice(
  client: ApiClient,
  id: string,
  input: UpsertModelPriceInput,
): Promise<{ model: ModelPrice }> {
  return client.patch<{ model: ModelPrice }>(`/model-prices/${encodeURIComponent(id)}`, input);
}

export function resetModelPrice(client: ApiClient, id: string): Promise<{ ok: true }> {
  return client.delete<{ ok: true }>(`/model-prices/${encodeURIComponent(id)}/override`);
}

export function deleteModelPrice(client: ApiClient, id: string): Promise<{ ok: true }> {
  return client.delete<{ ok: true }>(`/model-prices/${encodeURIComponent(id)}`);
}
