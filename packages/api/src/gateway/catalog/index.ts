import {
  defaultGatewayProviderManifestRegistry,
  listGatewayProviderManifests,
  type GatewayProviderManifestRegistry,
} from '@provon/gateway/providers/manifest-registry';
import type {
  GatewayModelCatalogEntry,
  GatewayProviderCatalog,
  GatewayProviderOption,
} from '@provon/gateway/catalog-view-types';
import type { GatewayProviderKeyRuntimeTargetProjection } from '@provon/gateway/providers/keys';

export type {
  GatewayModelCatalogEntry,
  GatewayModelCategory,
  GatewayModelOption,
  GatewayModelSelectionGroup,
  GatewayModelSelectionGroupId,
  GatewayModelSelectionManifest,
  GatewayModelSelectionProviderStatus,
  GatewayModelSelectionSource,
  GatewayModelSelectionStatus,
  GatewayProviderCatalog,
  GatewayProviderModelPattern,
  GatewayProviderOption,
} from '@provon/gateway/catalog-view-types';
export {
  buildGatewayModelSelectionManifest,
  type BuildGatewayModelSelectionManifestInput,
} from './model-selection.js';

export interface BuildGatewayProviderCatalogInput {
  providerRegistry?: GatewayProviderManifestRegistry;
}

export function buildGatewayProviderCatalog(
  input: BuildGatewayProviderCatalogInput = {},
): GatewayProviderCatalog {
  const registry = input.providerRegistry ?? defaultGatewayProviderManifestRegistry;
  return {
    providers: registry.manifests.map(providerCatalogOption),
  };
}

export function addCustomProvidersToCatalog(
  catalog: GatewayProviderCatalog,
  targets: readonly Pick<
    GatewayProviderKeyRuntimeTargetProjection,
    'provider' | 'providerKind' | 'driverId' | 'displayName' | 'modelBindings'
  >[],
): GatewayProviderCatalog {
  const existing = new Set(catalog.providers.map((provider) => provider.value));
  const custom = targets
    .filter((target) => target.providerKind === 'custom' && !existing.has(target.provider))
    .map(
      (target): GatewayProviderOption => ({
        value: target.provider,
        label: target.displayName,
        driverId: target.driverId,
        providerKind: 'custom',
        iconHref:
          target.driverId === 'systemone' ? '/icons/systemone.svg' : '/icons/openai-compatible.svg',
        exampleModel: target.modelBindings[0]?.gatewayModelId ?? 'your-model',
        models: [],
        endpoints:
          target.driverId === 'systemone'
            ? ['decisions']
            : ['chat-completions', 'responses', 'embeddings'],
        baseUrlPlaceholder: 'Custom endpoint',
        customBaseUrl: true,
        note:
          target.driverId === 'systemone'
            ? 'Project-defined SystemOne-compatible decision provider.'
            : 'Project-defined OpenAI-compatible provider.',
      }),
    );
  return { providers: [...custom, ...catalog.providers] };
}

function providerCatalogOption(
  manifest: ReturnType<typeof listGatewayProviderManifests>[number],
): GatewayProviderOption {
  const catalog = manifest.catalog;
  const models = catalog?.models ?? [];
  const pricingProviders = models.length > 0 ? ['external'] : [];

  return {
    value: manifest.provider,
    label: manifest.displayName,
    driverId: manifest.provider,
    providerKind: 'preset',
    iconHref: `/icons/${manifest.provider}.svg`,
    exampleModel: catalog?.exampleModel ?? 'your-model',
    models: models.map(
      (model): GatewayModelCatalogEntry => ({
        id: model.id,
        label: model.label,
        ...(model.category ? { category: model.category } : {}),
        ...(model.description ? { description: model.description } : {}),
        ...(model.tags ? { tags: [...model.tags] } : {}),
      }),
    ),
    endpoints: manifest.capabilities.endpoints.map((capability) => capability.endpoint),
    baseUrlPlaceholder: catalog?.baseUrlPlaceholder ?? manifest.defaultBaseUrl ?? 'Custom endpoint',
    ...(manifest.aliases ? { aliases: [...manifest.aliases] } : {}),
    ...(manifest.modelPatterns.length > 0
      ? {
          modelPatterns: manifest.modelPatterns.map((pattern) => ({
            source: pattern.source,
            ...(pattern.flags ? { flags: pattern.flags } : {}),
          })),
        }
      : {}),
    ...(pricingProviders.length > 0 ? { pricingProviders } : {}),
    ...(manifest.customBaseUrl ? { customBaseUrl: true } : {}),
    ...(manifest.managed ? { managed: true } : {}),
    ...(catalog?.note ? { note: catalog.note } : {}),
  };
}
