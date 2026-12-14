import { decryptGatewayCredential } from '@provon/gateway/providers/credential-secrets';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import {
  intersectEndpointSupport,
  modelCategoryEndpointTypes,
  modelFamilyEndpointTypes,
} from '@provon/gateway/providers/model-endpoint-scope';
import type { GatewayProviderEndpoint } from '@provon/gateway/providers/types';
import type { GatewayProviderKeyListStore } from '@provon/gateway/providers/keys';
import type { GatewayProviderKeyManagementStore } from '@provon/gateway/providers/keys';
import { discoverProviderModels } from '@provon/gateway/providers/model-discovery';
import type { DiscoverProviderModelsResult } from '@provon/gateway/providers/model-discovery';
import { buildGatewayProviderCatalog } from '../catalog/index.js';

export type DiscoveryFamily = 'chat' | 'decision';

export interface DiscoverStoredModelsInput {
  organizationId: string;
  projectId: string;
  keyId: string;
}

export interface EnableDiscoveredModelsInput extends DiscoverStoredModelsInput {
  models: readonly string[];
  family?: DiscoveryFamily;
}

export interface EnableDiscoveredModelsResult {
  ok: true;
  /** Normalized model ids that were enabled. */
  enabled: string[];
  /** Whether an All-models key was materialized into explicit bindings. */
  materialized: boolean;
}

export class ProviderModelDiscoveryError extends Error {
  constructor(
    readonly code: string,
    readonly httpStatus: number,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderModelDiscoveryError';
  }
}

export interface ProviderModelDiscoveryServiceDeps {
  /** Runtime list store returning encrypted credentials (secret-bearing). */
  keyStore: GatewayProviderKeyListStore;
  /** Management store used to persist model bindings. */
  managementStore: GatewayProviderKeyManagementStore;
  credentialSecretKey: string;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
  fetchImpl?: typeof fetch;
}

const MAX_MODELS_PER_REQUEST = 200;

/**
 * Stored-key upstream model discovery plus the All→Specific safe materialization
 * that lets newly discovered ids join Ready models without shrinking the current
 * catalog-derived set.
 */
export function createProviderModelDiscoveryService(deps: ProviderModelDiscoveryServiceDeps) {
  async function loadKey(input: DiscoverStoredModelsInput) {
    const keys = await deps.keyStore.list({
      organizationId: input.organizationId,
      projectId: input.projectId,
      includeDisabled: true,
    });
    const key = keys.find((candidate) => candidate.id === input.keyId);
    if (!key) {
      throw new ProviderModelDiscoveryError(
        'GATEWAY_PROVIDER_KEY_NOT_FOUND',
        404,
        'Gateway Provider Key was not found.',
      );
    }
    return key;
  }

  async function decryptPrimarySecret(
    projectId: string,
    keyId: string,
    credentials: { id: string; encryptedSecret: string; enabled: boolean }[],
  ): Promise<string | null> {
    const credential = credentials.find((candidate) => candidate.enabled) ?? credentials[0];
    if (!credential?.encryptedSecret) return null;
    return decryptGatewayCredential({
      authSecret: deps.credentialSecretKey,
      projectId,
      credentialId: credential.id,
      encryptedSecret: credential.encryptedSecret,
    });
  }

  function resolveBaseUrl(key: {
    baseUrl: string | null;
    endpointConfig: {
      mode: string;
      baseUrl?: string;
      endpointUrls?: Record<string, string>;
    } | null;
  }): string | null {
    const config = key.endpointConfig;
    if (config) {
      if (config.mode === 'base-url' && config.baseUrl) return config.baseUrl;
      const chatUrl =
        config.endpointUrls?.['chat-completions'] ?? Object.values(config.endpointUrls ?? {})[0];
      if (chatUrl) return stripChatPath(chatUrl);
    }
    return key.baseUrl;
  }

  async function discoverByKey(
    input: DiscoverStoredModelsInput,
  ): Promise<DiscoverProviderModelsResult> {
    const key = await loadKey(input);
    const apiKey = await decryptPrimarySecret(input.projectId, key.id, key.credentials);
    return discoverProviderModels({
      provider: key.provider,
      driverId: key.driverId,
      authScheme: key.authScheme,
      baseUrl: resolveBaseUrl(key),
      ...(apiKey ? { apiKey } : {}),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.baseUrlPolicy ? { baseUrlPolicy: deps.baseUrlPolicy } : {}),
    });
  }

  async function enableModels(
    input: EnableDiscoveredModelsInput,
  ): Promise<EnableDiscoveredModelsResult> {
    const models = normalizeModelIds(input.models);
    if (models.length === 0) {
      throw new ProviderModelDiscoveryError(
        'GATEWAY_MODEL_DISCOVERY_EMPTY',
        400,
        'At least one model id is required.',
      );
    }
    if (models.length > MAX_MODELS_PER_REQUEST) {
      throw new ProviderModelDiscoveryError(
        'GATEWAY_MODEL_DISCOVERY_TOO_MANY',
        400,
        `At most ${MAX_MODELS_PER_REQUEST} models can be enabled at once.`,
      );
    }

    const key = await loadKey(input);
    const { organizationId, projectId, keyId } = input;
    const hasEnabledBinding = key.modelBindings.some((binding) => binding.enabled);
    let materialized = false;

    const catalog = buildGatewayProviderCatalog();
    const catalogProvider =
      catalog.providers.find((candidate) => candidate.value === key.provider) ??
      catalog.providers.find((candidate) => candidate.value === key.driverId);
    const supportedEndpoints = catalogProvider?.endpoints;

    // All mode (no enabled bindings): preserve the current catalog-derived set
    // as explicit bindings before adding discovered ids, otherwise the manifest
    // would collapse to Specific and hide the catalog models.
    if (!hasEnabledBinding && catalogProvider) {
      for (const model of catalogProvider.models) {
        await deps.managementStore.upsertModelBinding({
          organizationId,
          projectId,
          keyId,
          gatewayModelId: model.id,
          enabled: true,
          source: 'preset_manifest',
          endpointTypes: intersectEndpointSupport(
            modelCategoryEndpointTypes(model.category),
            supportedEndpoints,
          ),
          features: [],
        });
      }
      materialized = catalogProvider.models.length > 0;
    }

    // Materialization wrote explicit bindings with their full endpoint sets.
    // Reload so the merge below builds on those rows instead of the pre-write
    // snapshot, which would otherwise narrow overlapping catalog models to the
    // single family endpoint.
    const currentKey = materialized ? await loadKey(input) : key;

    const familyEndpoints = modelFamilyEndpointTypes(input.family ?? 'chat', supportedEndpoints);
    for (const modelId of models) {
      const existing = currentKey.modelBindings.find(
        (binding) => binding.gatewayModelId.trim().toLowerCase() === modelId.toLowerCase(),
      );
      const mergedEndpoints = mergeEndpoints(existing?.endpointTypes ?? [], familyEndpoints);
      await deps.managementStore.upsertModelBinding({
        organizationId,
        projectId,
        keyId,
        ...(existing ? { bindingId: existing.id } : {}),
        gatewayModelId: modelId,
        enabled: true,
        source: 'upstream_sync',
        endpointTypes: mergedEndpoints,
        features: existing?.features ?? [],
      });
    }

    return { ok: true, enabled: models, materialized };
  }

  return { discoverByKey, enableModels };
}

export type ProviderModelDiscoveryService = ReturnType<typeof createProviderModelDiscoveryService>;

export function normalizeModelIds(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id) continue;
    const dedupeKey = id.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push(id);
  }
  return result;
}

function mergeEndpoints(
  current: readonly GatewayProviderEndpoint[],
  additions: readonly GatewayProviderEndpoint[],
): GatewayProviderEndpoint[] {
  return [...new Set([...current, ...additions])];
}

function stripChatPath(url: string): string {
  return url.replace(/\/(chat\/completions|responses|messages)\/?$/i, '').replace(/\/+$/, '');
}
