import type { GatewayProviderManifestRegistry } from '../providers/manifest-registry.js';
import type { GatewayProjectRuntimeSnapshot } from '../routing/types.js';
import { gatewayAutoRouterEnabled } from '../settings/schema.js';
import type { GatewayProviderManifest } from '../providers/types.js';

export interface OpenAIModel {
  id: string;
  object: 'model';
  created: number;
  owned_by: string;
}

export interface OpenAIModelList {
  object: 'list';
  data: OpenAIModel[];
}

export interface BuildOpenAIModelListInput {
  providerRegistry: GatewayProviderManifestRegistry;
  runtimeSnapshot: GatewayProjectRuntimeSnapshot | null | undefined;
}

/**
 * Projects the models routable by one project into OpenAI's Models API shape.
 * Provider-prefixed ids are preserved because those are the ids accepted by
 * the Gateway HTTP API.
 */
export function buildOpenAIModelList(input: BuildOpenAIModelListInput): OpenAIModelList {
  const models = new Map<string, OpenAIModel>();
  const runtime = input.runtimeSnapshot;
  if (!runtime?.enabled) return { object: 'list', data: [] };

  for (const target of runtime.targets) {
    if (!targetCanRoute(target)) continue;
    const manifest = input.providerRegistry.manifest(target.driverId || target.provider);
    if (!manifest) continue;

    const enabledBindings = target.modelBindings.filter(
      (binding) => binding.enabled && binding.gatewayModelId.trim().length > 0,
    );
    if (enabledBindings.length > 0) {
      for (const binding of enabledBindings) {
        addModel(models, gatewayModelId(target.provider, binding.gatewayModelId), target.provider);
      }
      continue;
    }

    addManifestCatalogModels(models, manifest, target.provider);
  }

  for (const policy of runtime.config.modelPolicies ?? []) {
    if (!policy.modelPattern.includes('*')) addModel(models, policy.modelPattern, 'provon');
  }

  // Operator-managed providers (e.g. the official Provon catalog) expose public
  // model names at the deployment level independent of a project's own BYOK
  // targets. They carry no credential or endpoint detail, so listing them here
  // only enables discovery; invoking a listed model still requires auth and a
  // routable operator target.
  for (const manifest of input.providerRegistry.manifests) {
    if (manifest.managed !== true) continue;
    for (const catalogModel of manifest.catalog?.models ?? []) {
      addModel(models, catalogModel.id, manifest.provider);
    }
  }

  const hasAutoCandidate = runtime.targets.some(
    (target) =>
      target.authType === 'byok' &&
      targetCanRoute(target) &&
      target.modelBindings.some(
        (binding) =>
          binding.enabled && binding.gatewayModelId.trim() && binding.upstreamModelId.trim(),
      ),
  );
  if (gatewayAutoRouterEnabled(runtime.config) && hasAutoCandidate) {
    addModel(models, 'auto', 'provon');
  }

  return {
    object: 'list',
    data: [...models.values()].sort((left, right) => left.id.localeCompare(right.id)),
  };
}

export function findOpenAIModel(list: OpenAIModelList, modelId: string): OpenAIModel | null {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return null;
  return list.data.find((model) => model.id.toLowerCase() === normalized) ?? null;
}

function addManifestCatalogModels(
  models: Map<string, OpenAIModel>,
  manifest: GatewayProviderManifest,
  routedProvider: string,
): void {
  for (const model of manifest.catalog?.models ?? []) {
    addModel(models, gatewayModelId(routedProvider, model.id), routedProvider);
  }
}

function addModel(models: Map<string, OpenAIModel>, id: string, owner: string): void {
  const normalizedId = id.trim();
  if (!normalizedId) return;
  const key = normalizedId.toLowerCase();
  if (models.has(key)) return;
  models.set(key, {
    id: normalizedId,
    object: 'model',
    created: 0,
    owned_by: owner,
  });
}

function gatewayModelId(provider: string, model: string): string {
  const trimmedProvider = provider.trim();
  const trimmedModel = model.trim();
  return trimmedModel.toLowerCase().startsWith(`${trimmedProvider.toLowerCase()}/`)
    ? trimmedModel
    : `${trimmedProvider}/${trimmedModel}`;
}

function targetCanRoute(target: GatewayProjectRuntimeSnapshot['targets'][number]): boolean {
  if (!target.enabled) return false;
  if (target.authType !== 'byok' || target.authScheme?.kind === 'none') return true;
  return target.credentials.some((credential) => credential.enabled);
}
