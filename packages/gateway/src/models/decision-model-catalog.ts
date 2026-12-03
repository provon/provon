import type { GatewayProvider, GatewayProviderCatalogMetadata } from '../providers/types.js';

export const GATEWAY_DECISION_PROVIDER_MODEL_CATALOG: Partial<
  Record<GatewayProvider, GatewayProviderCatalogMetadata>
> = {
  liquid: decisionCatalog('liquid', 'd1.2', [
    {
      id: 'd1.2',
      label: 'd1.2',
      description: 'Default decision model for classification, routing, and scoring.',
    },
    {
      id: 'd1.2-ultra',
      label: 'd1.2 Ultra',
      description: 'Larger decision model for harder decisions.',
    },
  ]),
  fastino: decisionCatalog('fastino', 'glide', [
    {
      id: 'glide',
      label: 'GLiDE',
      description:
        'Decision model for classification, routing, and scoring with calibrated probabilities.',
    },
  ]),
  typesafe: decisionCatalog('typesafe', 'jev-latest', [
    {
      id: 'jev-latest',
      label: 'Jev 1.14',
      description: 'Latest stable Jev decision model. Resolves to the current versioned id.',
    },
  ]),
  subq: decisionCatalog('subq', 'subq-snap-latest', [
    {
      id: 'subq-snap-1.2',
      label: 'Snap 1.2',
      description: 'Default SubQ decision model for classification, routing, and scoring.',
    },
    {
      id: 'subq-snap-latest',
      label: 'Snap Latest',
      description: 'Alias that follows the newest SubQ Snap release.',
    },
  ]),
  systemone: {
    ...emptyCatalog('your-model'),
    baseUrlPlaceholder: 'https://api.example.com',
    note: 'Custom SystemOne-compatible decision endpoint. Model ids are routed as <provider>/<model>.',
  },
};

function emptyCatalog(exampleModel: string): GatewayProviderCatalogMetadata {
  return {
    exampleModel,
    models: [],
  };
}

function decisionCatalog(
  provider: string,
  exampleModel: string,
  models: readonly {
    id: string;
    label: string;
    description: string;
  }[],
): GatewayProviderCatalogMetadata {
  return {
    exampleModel: decisionGatewayModelId(provider, exampleModel),
    models: models.map((model) => ({
      id: decisionGatewayModelId(provider, model.id),
      label: model.label,
      category: 'decision',
      description: model.description,
    })),
  };
}

function decisionGatewayModelId(provider: string, modelId: string): string {
  const trimmed = modelId.trim();
  return trimmed.toLowerCase().startsWith(`${provider.toLowerCase()}/`)
    ? trimmed
    : `${provider}/${trimmed}`;
}
