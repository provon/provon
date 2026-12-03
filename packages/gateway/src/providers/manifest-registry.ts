/**
 * Provider catalog: manifests only, no drivers and no translators.
 *
 * Read-only consumers (HTTP catalog, settings, capability matrix) resolve
 * provider metadata here. Importing this module must never load a translator,
 * because preset drivers include the private Provon backend translator; keep
 * driver lookup in `./registry.ts` for that reason.
 */
import { PRESET_GATEWAY_PROVIDER_MANIFESTS } from './preset-provider-manifests.js';
import type { GatewayProvider, GatewayProviderManifest } from './types.js';

export interface GatewayProviderManifestRegistry {
  readonly manifests: readonly GatewayProviderManifest[];
  manifest(provider: string): GatewayProviderManifest | null;
  normalize(provider: string): string;
  priority(provider: string): number;
  inferProviders(model: string): string[];
  isKnownProvider(provider: string): provider is GatewayProvider;
}

export function createGatewayProviderManifestRegistry(
  manifests: readonly GatewayProviderManifest[],
): GatewayProviderManifestRegistry {
  const manifestsByProvider = new Map<string, GatewayProviderManifest>(
    manifests.map((manifest) => [manifest.provider, manifest]),
  );
  const providerAliases = new Map<string, string>(
    manifests.flatMap((manifest) =>
      (manifest.aliases ?? []).map((alias) => [alias.toLowerCase(), manifest.provider] as const),
    ),
  );
  const normalize = (provider: string): string => {
    const normalized = provider.trim().toLowerCase();
    return providerAliases.get(normalized) ?? normalized;
  };
  const manifest = (provider: string): GatewayProviderManifest | null =>
    manifestsByProvider.get(normalize(provider)) ?? null;

  return {
    manifests,
    manifest,
    normalize,
    priority(provider) {
      return manifest(provider)?.priority ?? 1000;
    },
    inferProviders(model) {
      const direct = manifests
        .filter((candidate) => candidate.modelPatterns.some((pattern) => pattern.test(model)))
        .map((candidate) => candidate.provider);
      if (direct.length > 0) return direct;
      return manifests
        .filter((candidate) => candidate.openAICompatible)
        .map((candidate) => candidate.provider);
    },
    isKnownProvider(provider): provider is GatewayProvider {
      return manifestsByProvider.has(normalize(provider));
    },
  };
}

/** The managed provider manifest is appended only when the deployment serves managed models. */
export const DEFAULT_GATEWAY_PROVIDER_MANIFESTS = PRESET_GATEWAY_PROVIDER_MANIFESTS;

export const defaultGatewayProviderManifestRegistry = createGatewayProviderManifestRegistry(
  DEFAULT_GATEWAY_PROVIDER_MANIFESTS,
);

export function listGatewayProviderManifests(): readonly GatewayProviderManifest[] {
  return defaultGatewayProviderManifestRegistry.manifests;
}

export function getGatewayProviderManifest(provider: string): GatewayProviderManifest | null {
  return defaultGatewayProviderManifestRegistry.manifest(provider);
}

export function normalizeProviderName(provider: string): string {
  return defaultGatewayProviderManifestRegistry.normalize(provider);
}
