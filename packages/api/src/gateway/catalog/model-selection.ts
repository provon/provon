import type { GatewayCapabilityMatrix } from '@provon/gateway/providers/capabilities';
import type {
  GatewayProviderEndpoint,
  GatewayProviderFeature,
} from '@provon/gateway/providers/types';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import type {
  GatewayModelCatalogEntry,
  GatewayModelCategory,
  GatewayModelOption,
  GatewayModelSelectionGroup,
  GatewayModelSelectionGroupId,
  GatewayModelSelectionManifest,
  GatewayProviderCatalog,
  GatewayProviderOption,
} from './types.js';

export interface BuildGatewayModelSelectionManifestInput {
  catalog: GatewayProviderCatalog;
  matrix: GatewayCapabilityMatrix;
  runtimeSnapshot?: GatewayProjectRuntimeSnapshot | null;
  endpoint?: GatewayProviderEndpoint | null;
  features?: readonly GatewayProviderFeature[];
}

const CATEGORY_ENDPOINTS: Partial<Record<GatewayModelCategory, GatewayProviderEndpoint[]>> = {
  text: ['chat-completions', 'responses', 'messages'],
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

const GROUP_LABELS: Record<GatewayModelSelectionGroupId, string> = {
  auto: 'Auto',
  ready: 'Connected',
  custom: 'Custom model',
  'needs-setup': 'Available after setup',
  unsupported: 'Unavailable here',
};

/** Endpoints a catalog category natively serves; empty means generic text. */
export function catalogEndpointsForModelCategory(
  category: GatewayModelCategory | undefined,
): GatewayProviderEndpoint[] {
  if (!category) return ['chat-completions', 'responses', 'messages'];
  return CATEGORY_ENDPOINTS[category] ?? [];
}

export function buildGatewayModelSelectionManifest(
  input: BuildGatewayModelSelectionManifestInput,
): GatewayModelSelectionManifest {
  const endpoint = input.endpoint ?? null;
  const features = [...new Set(input.features ?? [])];
  // Provider-manifest endpoint capabilities are the transport baseline (e.g.
  // OpenAI-compatible chat endpoints always stream). An explicit binding may
  // declare a narrower model feature set, but it should not strip transport
  // capabilities the provider endpoint demonstrably supports; the runtime gates
  // those on the manifest, so the picker must agree. Synthetic matrices without
  // provider entries contribute no baseline and keep strict binding semantics.
  const baselineFeatures = buildBaselineFeatures(input.matrix.providers);
  const readyKeysByProvider = new Map(
    input.catalog.providers.map((provider) => [
      provider.value,
      input.matrix.keys.filter(
        (key) =>
          key.provider === provider.value &&
          key.enabled &&
          key.enabledCredentialCount > 0 &&
          keyEndpointSupports(
            key,
            endpoint,
            features,
            baselineFeatures.get(`${key.provider}\u0000${endpoint ?? ''}`) ?? [],
          ),
      ),
    ]),
  );

  const options = new Map<string, GatewayModelOption>();

  // Auto Router ranks chat-capable targets. Decision requests expose concrete
  // decision models so the selected model and its answers stay attributable.
  if (endpoint !== 'decisions') {
    const autoRouterOn = autoRouterEnabled(input.runtimeSnapshot);
    const autoReady = autoRouterReady(
      input.runtimeSnapshot,
      readyKeysByProvider,
      endpoint,
      features,
      baselineFeatures,
    );
    upsertOption(options, {
      value: 'auto',
      provider: '',
      providerLabel: 'Auto Router',
      model: 'auto',
      modelLabel: 'Auto',
      iconHref: '/icons/provon.svg',
      status: autoReady ? 'ready' : 'needs-setup',
      source: 'auto-router',
      available: autoReady,
      disabledReason: autoReady
        ? undefined
        : autoRouterOn
          ? 'Connect a model with chat capabilities to use Auto Router.'
          : 'Enable Auto Router to let Provon choose the best model.',
      description: 'Provon chooses from connected models at runtime.',
      tags: ['routing', 'fallback'],
    });
  }

  for (const provider of input.catalog.providers) {
    const readyKeys = readyKeysByProvider.get(provider.value) ?? [];
    const providerReady = provider.managed === true || readyKeys.length > 0;

    if (provider.managed === true) {
      appendManagedProviderOptions(options, provider, input.matrix, endpoint, features);
    } else if (providerReady) {
      appendReadyProviderOptions(
        options,
        provider,
        readyKeys,
        endpoint,
        features,
        baselineFeatures,
      );
    } else {
      appendSetupProviderOptions(options, provider, endpoint);
    }
  }

  const orderedOptions = [...options.values()];
  return {
    endpoint,
    features,
    options: orderedOptions,
    groups: buildGroups(orderedOptions),
    providers: input.catalog.providers.map((provider) => {
      const readyKeys = readyKeysByProvider.get(provider.value) ?? [];
      const providerReady = provider.managed === true || readyKeys.length > 0;
      return {
        provider: provider.value,
        providerLabel: provider.label,
        iconHref: provider.iconHref,
        status: providerReady ? 'ready' : 'needs-setup',
        readyTargetCount: readyKeys.length,
        modelCount: provider.models.length,
        customModel: provider.customBaseUrl === true || provider.models.length === 0,
        ...(providerReady
          ? {}
          : { disabledReason: `Configure ${provider.label} credentials to use its models.` }),
      };
    }),
  };
}

function appendManagedProviderOptions(
  options: Map<string, GatewayModelOption>,
  provider: GatewayProviderOption,
  matrix: GatewayCapabilityMatrix,
  endpoint: GatewayProviderEndpoint | null,
  features: readonly GatewayProviderFeature[],
): void {
  const capability = matrix.providers.find((entry) => entry.provider === provider.value);
  const cell = endpoint ? capability?.endpoints.find((entry) => entry.endpoint === endpoint) : null;
  const supportedFeatures = cell?.features ?? capability?.features ?? [];
  const supported =
    (!endpoint || Boolean(cell && cell.status !== 'unsupported')) &&
    features.every((feature) => supportedFeatures.includes(feature));
  for (const model of provider.models) {
    const available = supported && modelSupportsEndpoint(model, endpoint);
    upsertOption(options, {
      ...modelOption(provider, model),
      status: available ? 'ready' : 'unsupported',
      source: 'catalog',
      available,
      ...(available
        ? {}
        : { disabledReason: 'This model does not support the requested endpoint or features.' }),
    });
  }
}

function appendReadyProviderOptions(
  options: Map<string, GatewayModelOption>,
  provider: GatewayProviderOption,
  readyKeys: GatewayCapabilityMatrix['keys'],
  endpoint: GatewayProviderEndpoint | null,
  features: readonly GatewayProviderFeature[],
  baselineFeatures: Map<string, readonly GatewayProviderFeature[]>,
): void {
  const keysWithBindings = readyKeys.filter((key) =>
    key.modelBindings.some((binding) => binding.enabled),
  );
  const keysWithoutBindings = readyKeys.filter(
    (key) => !key.modelBindings.some((binding) => binding.enabled),
  );

  if (keysWithBindings.length > 0) {
    for (const key of keysWithBindings) {
      for (const binding of key.modelBindings) {
        if (!binding.enabled || !binding.gatewayModelId.trim()) continue;
        const resolvedEndpoint = bindingEndpointForKey(key, endpoint);
        const baseline =
          baselineFeatures.get(`${key.provider}\u0000${resolvedEndpoint ?? ''}`) ?? [];
        if (!bindingSupports(binding, resolvedEndpoint, features, baseline)) continue;
        const model = modelCatalogEntry(provider, binding.gatewayModelId);
        upsertOption(options, {
          ...modelOption(
            provider,
            model,
            gatewayModelValue(provider.value, binding.gatewayModelId),
          ),
          status: 'ready',
          source: 'provider-key-binding',
          targetId: key.id,
          targetLabel: key.displayName,
          endpointTypes: [...binding.endpointTypes],
          features: [...binding.features],
          bindingSource: binding.source,
          contextWindow: binding.contextWindow,
          maxOutputTokens: binding.maxOutputTokens,
          pricingProfileId: binding.pricingProfileId,
          available: true,
        });
      }
    }
  }

  const catalogModels = provider.models.filter((model) => modelSupportsEndpoint(model, endpoint));
  if (keysWithoutBindings.length > 0 && catalogModels.length > 0) {
    for (const model of catalogModels) {
      upsertOption(options, {
        ...modelOption(provider, model),
        status: 'ready',
        source: 'catalog',
        targetId: keysWithoutBindings[0]?.id,
        targetLabel: keysWithoutBindings[0]?.displayName,
        available: true,
      });
    }
    return;
  }

  if (keysWithBindings.length === 0) {
    // A provider with a catalog but no model for this endpoint is simply not
    // eligible here. Only catalog-less providers offer a free-form model id.
    if (provider.models.length > 0) return;
    appendCustomProviderOption(options, provider, 'custom-required');
  }
}

function appendSetupProviderOptions(
  options: Map<string, GatewayModelOption>,
  provider: GatewayProviderOption,
  endpoint: GatewayProviderEndpoint | null,
): void {
  const models = provider.models.filter((model) => modelSupportsEndpoint(model, endpoint));
  if (models.length === 0) {
    if (provider.models.length > 0 && !provider.customBaseUrl) return;
    appendCustomProviderOption(options, provider, 'needs-setup');
    return;
  }
  if (provider.customBaseUrl) {
    appendCustomProviderOption(options, provider, 'needs-setup');
    return;
  }

  for (const model of models) {
    upsertOption(options, {
      ...modelOption(provider, model),
      status: 'needs-setup',
      source: 'catalog',
      available: false,
      disabledReason: `Configure ${provider.label} credentials to use this model.`,
    });
  }
}

function appendCustomProviderOption(
  options: Map<string, GatewayModelOption>,
  provider: GatewayProviderOption,
  status: 'custom-required' | 'needs-setup',
): void {
  const ready = status === 'custom-required';
  upsertOption(options, {
    value: gatewayModelValue(provider.value, provider.exampleModel),
    provider: provider.value,
    providerLabel: provider.label,
    model: provider.exampleModel,
    modelLabel: provider.exampleModel,
    iconHref: provider.iconHref,
    status,
    source: 'custom-provider',
    customModel: true,
    available: ready,
    disabledReason: ready
      ? 'Enter the deployment or model id configured by this provider.'
      : `Configure ${provider.label} credentials before using a custom model.`,
    description: provider.note,
  });
}

function modelOption(
  provider: GatewayProviderOption,
  model: GatewayModelCatalogEntry,
  value = gatewayModelValue(provider.value, model.id),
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
  };
}

function modelCatalogEntry(
  provider: GatewayProviderOption,
  modelId: string,
): GatewayModelCatalogEntry {
  const normalized = modelId.trim().toLowerCase();
  const tail = normalized.startsWith(`${provider.value}/`)
    ? normalized.slice(provider.value.length + 1)
    : normalized;
  return (
    provider.models.find((model) => {
      const candidate = model.id.toLowerCase();
      return candidate === normalized || candidate === tail;
    }) ?? { id: modelId, label: modelId }
  );
}

function modelSupportsEndpoint(
  model: GatewayModelCatalogEntry,
  endpoint: GatewayProviderEndpoint | null,
): boolean {
  if (!endpoint) return true;
  if (!model.category) return endpoint === 'chat-completions' || endpoint === 'responses';
  return CATEGORY_ENDPOINTS[model.category]?.includes(endpoint) ?? false;
}

function keyEndpointSupports(
  key: GatewayCapabilityMatrix['keys'][number],
  endpoint: GatewayProviderEndpoint | null,
  features: readonly GatewayProviderFeature[],
  baselineFeatures: readonly GatewayProviderFeature[] = [],
): boolean {
  if (!endpoint) return true;
  const cell = key.endpoints.find((entry) => entry.endpoint === endpoint);
  if (!cell || cell.status === 'disabled' || cell.status === 'unsupported') return false;
  if (features.length === 0) return true;
  const supported = new Set([...cell.features, ...baselineFeatures]);
  return features.every((feature) => supported.has(feature));
}

function bindingSupports(
  binding: {
    endpointTypes: readonly GatewayProviderEndpoint[];
    features: readonly GatewayProviderFeature[];
  },
  endpoint: GatewayProviderEndpoint | null,
  features: readonly GatewayProviderFeature[],
  baselineFeatures: readonly GatewayProviderFeature[] = [],
): boolean {
  const endpointMatches =
    endpoint === null ||
    binding.endpointTypes.length === 0 ||
    binding.endpointTypes.includes(endpoint);
  // An empty feature list means "no restriction". An explicit list is refined by
  // the provider endpoint manifest baseline so transport features the provider
  // universally supports (streaming, etc.) are not dropped by a narrow binding.
  const featureMatches =
    binding.features.length === 0 ||
    features.every(
      (feature) => binding.features.includes(feature) || baselineFeatures.includes(feature),
    );
  return endpointMatches && featureMatches;
}

function buildBaselineFeatures(
  providers: GatewayCapabilityMatrix['providers'],
): Map<string, readonly GatewayProviderFeature[]> {
  const map = new Map<string, readonly GatewayProviderFeature[]>();
  for (const provider of providers) {
    for (const cell of provider.endpoints) {
      map.set(`${provider.provider}\u0000${cell.endpoint}`, cell.features);
    }
  }
  return map;
}

function bindingEndpointForKey(
  key: GatewayCapabilityMatrix['keys'][number],
  endpoint: GatewayProviderEndpoint | null,
): GatewayProviderEndpoint | null {
  if (!endpoint) return null;
  return key.endpoints.find((entry) => entry.endpoint === endpoint)?.bridgesTo ?? endpoint;
}

function autoRouterEnabled(
  runtimeSnapshot: GatewayProjectRuntimeSnapshot | null | undefined,
): boolean {
  return Boolean(runtimeSnapshot?.enabled && runtimeSnapshot.config.autoRouter?.enabled);
}

function autoRouterReady(
  runtimeSnapshot: GatewayProjectRuntimeSnapshot | null | undefined,
  readyKeysByProvider: Map<string, GatewayCapabilityMatrix['keys']>,
  endpoint: GatewayProviderEndpoint | null,
  features: readonly GatewayProviderFeature[],
  baselineFeatures: Map<string, readonly GatewayProviderFeature[]>,
): boolean {
  if (!runtimeSnapshot?.enabled || !runtimeSnapshot.config.autoRouter?.enabled) return false;
  const providerKeyReady = [...readyKeysByProvider.values()].some((keys) =>
    keys.some((key) =>
      key.modelBindings.some((binding) => {
        const resolvedEndpoint = bindingEndpointForKey(key, endpoint);
        const baseline =
          baselineFeatures.get(`${key.provider}\u0000${resolvedEndpoint ?? ''}`) ?? [];
        return binding.enabled && bindingSupports(binding, resolvedEndpoint, features, baseline);
      }),
    ),
  );
  return providerKeyReady;
}

function gatewayModelValue(provider: string, model: string): string {
  const trimmed = model.trim();
  return trimmed.toLowerCase().startsWith(`${provider.toLowerCase()}/`)
    ? trimmed
    : `${provider}/${trimmed}`;
}

function upsertOption(options: Map<string, GatewayModelOption>, option: GatewayModelOption): void {
  const key = option.value.toLowerCase();
  const existing = options.get(key);
  if (!existing || statusRank(option) < statusRank(existing)) {
    options.set(key, option);
  }
}

function statusRank(option: GatewayModelOption): number {
  if (option.source === 'auto-router') return 0;
  switch (option.status) {
    case 'ready':
      return 1;
    case 'custom-required':
      return 2;
    case 'needs-setup':
      return 3;
    case 'unsupported':
      return 4;
    default:
      return 1;
  }
}

function buildGroups(options: GatewayModelOption[]): GatewayModelSelectionGroup[] {
  const groupIds: GatewayModelSelectionGroupId[] = [
    'auto',
    'ready',
    'custom',
    'needs-setup',
    'unsupported',
  ];
  return groupIds.flatMap((id) => {
    const optionValues = options
      .filter((option) => groupIdForOption(option) === id)
      .map((option) => option.value);
    return optionValues.length > 0 ? [{ id, label: GROUP_LABELS[id], optionValues }] : [];
  });
}

function groupIdForOption(option: GatewayModelOption): GatewayModelSelectionGroupId {
  if (option.source === 'auto-router') return 'auto';
  if (option.status === 'custom-required') return 'custom';
  if (option.status === 'needs-setup') return 'needs-setup';
  if (option.status === 'unsupported') return 'unsupported';
  return 'ready';
}
