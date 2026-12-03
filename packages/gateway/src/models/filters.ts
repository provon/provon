import type { ModelPrice } from '@provon/model-pricing/types';
import type { GatewayProviderModelDefinition } from './types.js';

const PROVIDER_MODEL_NAMESPACES: Record<string, readonly string[]> = {
  openrouter: ['*'],
  openai: ['openai'],
  anthropic: ['anthropic'],
  gemini: ['google'],
  'gemini-enterprise': ['google'],
  deepseek: ['deepseek'],
  xai: ['xai', 'x-ai'],
  qwen: ['alibaba', 'qwen'],
  kimi: ['moonshotai'],
  mistral: ['mistral', 'mistralai'],
  minimax: ['minimax'],
  zai: ['zai', 'z-ai'],
  cohere: ['cohere'],
  perplexity: ['perplexity'],
  nvidia: ['nvidia'],
  cerebras: ['cerebras'],
  stepfun: ['stepfun'],
  mimo: ['xiaomi'],
  doubao: ['bytedance-seed', 'bytedance'],
  liquid: ['liquid'],
  fastino: ['fastino'],
  typesafe: ['typesafe'],
  subq: ['subq'],
};

export function filterGatewayModelPricesForProvider(
  provider: string,
  models: readonly ModelPrice[],
): ModelPrice[] {
  const normalizedProvider = provider.trim().toLowerCase();
  const namespaces = PROVIDER_MODEL_NAMESPACES[normalizedProvider] ?? [];

  return models.filter((model) => {
    if (model.providerId === normalizedProvider) return true;
    if (model.providerId) return false;
    if (namespaces.includes('*')) return true;
    return modelMatchesNamespaces(model.catalogId ?? '', namespaces);
  });
}

export function filterGatewayModelDefinitionsForProvider(
  provider: string,
  definitions: readonly GatewayProviderModelDefinition[],
): GatewayProviderModelDefinition[] {
  const normalizedProvider = provider.trim().toLowerCase();
  const namespaces = PROVIDER_MODEL_NAMESPACES[normalizedProvider] ?? [];
  return definitions.filter((definition) => {
    if (namespaces.includes('*')) return true;
    return modelMatchesNamespaces(definition.id, namespaces);
  });
}

function gatewayModelNamespacesForProvider(provider: string): readonly string[] {
  return PROVIDER_MODEL_NAMESPACES[provider.trim().toLowerCase()] ?? [];
}

export function gatewayProviderModelId(provider: string, modelId: string): string {
  const namespaces = gatewayModelNamespacesForProvider(provider);
  if (namespaces.includes('*')) return modelId;

  const normalizedModel = modelId.toLowerCase();
  for (const namespace of namespaces) {
    const namespacePrefix = `${namespace}/`;
    if (normalizedModel.startsWith(namespacePrefix)) return modelId.slice(namespacePrefix.length);

    const routedPrefix = `~${namespace}/`;
    if (normalizedModel.startsWith(routedPrefix)) return modelId.slice(routedPrefix.length);
  }
  return modelId;
}

function modelMatchesNamespaces(modelId: string, namespaces: readonly string[]): boolean {
  if (namespaces.includes('*')) return true;

  const normalizedModel = modelId.toLowerCase();
  return namespaces.some(
    (namespace) =>
      normalizedModel.startsWith(`${namespace}/`) || normalizedModel.startsWith(`~${namespace}/`),
  );
}
