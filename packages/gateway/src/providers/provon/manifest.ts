import type { GatewayProviderManifest } from '../types.js';

/**
 * Manifest for the official Provon provider. It exists in a deployment's
 * registry only when that deployment serves managed models. It is a managed
 * provider: callers never configure a key or endpoint for it, and its vendor
 * targets stay operator-only. The catalog lists public model names only.
 */
export function createProvonProviderManifest(
  models: readonly string[] = [],
): GatewayProviderManifest {
  return {
    provider: 'provon',
    displayName: 'Provon',
    priority: 5,
    authScheme: { kind: 'none' },
    openAICompatible: false,
    modelPatterns: [],
    managed: true,
    catalog: {
      exampleModel: models[0] ?? '',
      models: models.map((id) => ({ id, label: id.slice('provon/'.length) || id })),
    },
    capabilities: {
      endpoints: [
        {
          endpoint: 'chat-completions',
          paths: ['/chat/completions', '/v1/chat/completions'],
          translated: false,
          features: ['streaming', 'tool-calling', 'structured-outputs', 'usage-metadata'],
        },
      ],
      features: ['streaming', 'tool-calling', 'structured-outputs', 'usage-metadata'],
    },
  };
}
