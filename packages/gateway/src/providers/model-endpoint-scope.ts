import type { GatewayProviderEndpoint, GatewayProviderModelCategory } from './types.js';

/**
 * Endpoint families a chat/text model can be exposed through. The gateway
 * speaks three external chat protocols — OpenAI Chat Completions, OpenAI
 * Responses and Anthropic Messages — and drivers translate between them.
 */
export const CHAT_MODEL_ENDPOINT_TYPES: readonly GatewayProviderEndpoint[] = [
  'chat-completions',
  'responses',
  'messages',
];

/**
 * Endpoint families each model category natively serves. A model type fixes
 * its capability scope; callers intersect it with the provider driver's
 * supported families before persisting a binding.
 */
const CATEGORY_ENDPOINT_TYPES: Partial<
  Record<GatewayProviderModelCategory, readonly GatewayProviderEndpoint[]>
> = {
  text: CHAT_MODEL_ENDPOINT_TYPES,
  embeddings: ['embeddings'],
  image: ['image-generations', 'image-edits', 'image-variations'],
  audio: ['audio-transcriptions', 'audio-speech'],
  video: ['videos', 'video-edits', 'video-extensions'],
  rerank: ['rerank'],
  moderation: ['moderations'],
  classification: ['classify'],
  ocr: ['ocr'],
  document: ['ocr', 'pipeline'],
  asr: ['audio-transcriptions'],
  tts: ['audio-speech'],
  segmentation: ['pipeline'],
  detection: ['pipeline'],
  forecasting: ['pipeline'],
  decision: ['decisions'],
};

/** Endpoint families a catalog model category serves; an unknown category is chat text. */
export function modelCategoryEndpointTypes(
  category: GatewayProviderModelCategory | undefined,
): GatewayProviderEndpoint[] {
  if (!category) return [...CHAT_MODEL_ENDPOINT_TYPES];
  return [...(CATEGORY_ENDPOINT_TYPES[category] ?? [])];
}

/** Inventory family a model is added from. */
export type ModelEndpointFamily = 'chat' | 'decision';

/**
 * Canonical endpoint scope for a model added from a family inventory,
 * narrowed to what the provider driver can actually serve.
 *
 * An empty stored endpoint list is the all-endpoints wildcard, so the result
 * must never be empty. Providers without capability metadata, or whose
 * capability list matches none of the canonical families, keep the canonical
 * scope rather than collapsing into a wildcard.
 */
export function modelFamilyEndpointTypes(
  family: ModelEndpointFamily,
  supportedEndpoints?: readonly GatewayProviderEndpoint[] | null,
): GatewayProviderEndpoint[] {
  const canonical: readonly GatewayProviderEndpoint[] =
    family === 'decision' ? ['decisions'] : CHAT_MODEL_ENDPOINT_TYPES;
  return intersectEndpointSupport(canonical, supportedEndpoints);
}

/** Keep only endpoint families the provider supports; never return an empty scope. */
export function intersectEndpointSupport(
  endpointTypes: readonly GatewayProviderEndpoint[],
  supportedEndpoints?: readonly GatewayProviderEndpoint[] | null,
): GatewayProviderEndpoint[] {
  if (!supportedEndpoints || supportedEndpoints.length === 0) {
    return [...endpointTypes];
  }
  const supported = new Set(supportedEndpoints);
  const narrowed = endpointTypes.filter((endpoint) => supported.has(endpoint));
  return narrowed.length > 0 ? narrowed : [...endpointTypes];
}
