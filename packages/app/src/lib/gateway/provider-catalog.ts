import type {
  GatewayModelCatalogEntry,
  GatewayModelOption,
  GatewayProviderCatalog,
  GatewayProviderOption,
} from '@provon/gateway/catalog-view-types';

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

export const EMPTY_GATEWAY_PROVIDER_CATALOG: GatewayProviderCatalog = { providers: [] };

/** Gateway route value for Auto Router; the picker option with source `auto-router`. */
export const AUTO_ROUTER_MODEL = 'auto';

/** Normalizes a stored checker model ref: empty or `auto` means Auto Router. */
export function normalizeAutoModelRef(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed && trimmed.toLowerCase() !== AUTO_ROUTER_MODEL ? trimmed : AUTO_ROUTER_MODEL;
}

export function normalizeGatewayProviderKey(
  catalog: GatewayProviderCatalog,
  provider: string,
): string {
  const normalized = provider.trim().toLowerCase();
  if (!normalized) return normalized;
  return (
    catalog.providers.find(
      (option) => option.value === normalized || option.aliases?.includes(normalized),
    )?.value ?? normalized
  );
}

export function getProviderOption(
  catalog: GatewayProviderCatalog,
  provider: string,
): GatewayProviderOption | undefined {
  const normalized = normalizeGatewayProviderKey(catalog, provider);
  return catalog.providers.find((option) => option.value === normalized);
}

export function gatewayModelRoute(provider: string, modelId: string): string {
  const normalizedProvider = provider.trim();
  const normalizedModel = modelId.trim();
  return !normalizedProvider ||
    normalizedModel.toLowerCase().startsWith(`${normalizedProvider.toLowerCase()}/`)
    ? normalizedModel
    : `${normalizedProvider}/${normalizedModel}`;
}

export function parseGatewayModelRoute(
  catalog: GatewayProviderCatalog,
  value: string,
): { provider: string; model: string } | null {
  if (!value) return null;
  const slash = value.indexOf('/');
  if (slash <= 0 || slash === value.length - 1) return null;
  return {
    provider: normalizeGatewayProviderKey(catalog, value.slice(0, slash)),
    model: value.slice(slash + 1),
  };
}

export function inferGatewayModelOption(
  catalog: GatewayProviderCatalog,
  value: string,
): GatewayModelOption | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = parseGatewayModelRoute(catalog, trimmed);
  if (parsed) {
    const provider = getProviderOption(catalog, parsed.provider);
    if (provider) {
      return modelOption(provider, modelCatalogEntry(provider, parsed.model), trimmed);
    }

    const tailProviderKey = inferProviderKeyForModel(catalog, parsed.model);
    const tailProvider = tailProviderKey ? getProviderOption(catalog, tailProviderKey) : undefined;
    if (tailProvider) {
      return modelOption(tailProvider, modelCatalogEntry(tailProvider, parsed.model), trimmed);
    }
  }

  const providerKey = inferProviderKeyForModel(catalog, trimmed);
  const provider = providerKey ? getProviderOption(catalog, providerKey) : undefined;
  if (provider) {
    return modelOption(provider, modelCatalogEntry(provider, trimmed), trimmed);
  }
  return null;
}

export function findGatewayModelSelectionOption(
  options: readonly GatewayModelOption[],
  value: string | null | undefined,
): GatewayModelOption | null {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return null;
  const exact = options.find((option) => option.value.toLowerCase() === normalized);
  if (exact) return exact;
  const slash = normalized.indexOf('/');
  const tail = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  return (
    options.find(
      (option) =>
        option.source !== 'auto-router' &&
        option.model.toLowerCase() === tail &&
        (option.status === 'ready' || option.status === 'custom-required'),
    ) ?? null
  );
}

export function isGatewayModelSelectionReady(
  options: readonly GatewayModelOption[],
  value: string | null | undefined,
): boolean {
  const option = findGatewayModelSelectionOption(options, value);
  return option?.status === 'ready' || option?.status === 'custom-required';
}

function modelOption(
  provider: GatewayProviderOption,
  model: GatewayModelCatalogEntry,
  value = gatewayModelRoute(provider.value, model.id),
): GatewayModelOption {
  return {
    value,
    provider: provider.value,
    providerLabel: provider.label,
    model: model.id,
    modelLabel: model.label,
    iconHref: provider.iconHref,
    category: model.category,
    description: model.description,
    tags: model.tags,
    available: true,
  };
}

function modelCatalogEntry(
  provider: GatewayProviderOption,
  modelId: string,
): GatewayModelCatalogEntry {
  return (
    provider.models.find((model) => model.id.toLowerCase() === modelId.toLowerCase()) ?? {
      id: modelId,
      label: modelId,
    }
  );
}

function inferProviderKeyForModel(catalog: GatewayProviderCatalog, model: string): string | null {
  const trimmed = model.trim();
  if (!trimmed) return null;
  const exactProvider = catalog.providers.find((provider) =>
    provider.models.some((entry) => entry.id.toLowerCase() === trimmed.toLowerCase()),
  );
  if (exactProvider) return exactProvider.value;

  return (
    catalog.providers.find((provider) =>
      provider.modelPatterns?.some((pattern) => modelPatternMatches(pattern, trimmed)),
    )?.value ?? null
  );
}

function modelPatternMatches(pattern: { source: string; flags?: string }, value: string): boolean {
  try {
    return new RegExp(pattern.source, pattern.flags).test(value);
  } catch {
    return false;
  }
}
