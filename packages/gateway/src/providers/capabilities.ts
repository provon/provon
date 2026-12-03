import { gatewayEndpointForPath, GATEWAY_ENDPOINT_CAPABILITIES } from './endpoints.js';
import { listGatewayProviderManifests } from './manifest-registry.js';
import type { RequestContext } from '@provon/auth/request-context';
import type {
  GatewayProviderEndpoint,
  GatewayProviderEndpointCapability,
  GatewayProviderFeature,
  GatewayProviderManifest,
} from './types.js';
import type {
  GatewayProviderKeyModelBindingRecord,
  GatewayProviderKeyWithCredentials,
} from './keys.js';
import { arrayValue, parseJsonRecord, recordValue } from '../http/json.js';
import { endpointConfigBridgeTarget, endpointConfigSupportStatus } from './endpoint-config.js';

type GatewayEndpointSupportStatus = 'unsupported' | 'native' | 'translated' | 'bridged';

export interface GatewayEndpointMatrixEntry {
  endpoint: GatewayProviderEndpoint;
  paths: string[];
}

export interface GatewayProviderEndpointMatrixCell {
  endpoint: GatewayProviderEndpoint;
  status: GatewayEndpointSupportStatus;
  paths: string[];
  features: GatewayProviderFeature[];
  translated: boolean;
  bridgesTo: GatewayProviderEndpoint | null;
  nativeEndpoint: string | null;
  requestShape: string | null;
  responseShape: string | null;
}

export interface GatewayProviderCapabilityMatrixEntry {
  provider: string;
  displayName: string;
  priority: number;
  openAICompatible: boolean;
  customBaseUrl: boolean;
  requiresBaseUrl: boolean;
  modelPatterns: string[];
  features: GatewayProviderFeature[];
  endpoints: GatewayProviderEndpointMatrixCell[];
}

interface GatewayProviderKeyModelBindingMatrixEntry {
  id: string;
  keyId: string;
  gatewayModelId: string;
  upstreamModelId: string;
  endpointTypes: GatewayProviderEndpoint[];
  features: GatewayProviderFeature[];
  metadata: Record<string, unknown>;
  source: GatewayProviderKeyModelBindingRecord['source'];
  enabled: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  pricingProfileId: string | null;
  lastSyncedAt: number | null;
}

export interface GatewayProviderKeyEndpointMatrixCell {
  endpoint: GatewayProviderEndpoint;
  status: GatewayEndpointSupportStatus | 'available' | 'disabled';
  bridgesTo: GatewayProviderEndpoint | null;
  modelBindingCount: number | null;
  features: GatewayProviderFeature[];
  sources: GatewayProviderKeyModelBindingRecord['source'][];
}

export interface GatewayProviderKeyCapabilityMatrixEntry {
  id: string;
  provider: string;
  driverId: string;
  providerKind: GatewayProviderKeyWithCredentials['providerKind'];
  displayName: string;
  enabled: boolean;
  baseUrl: string | null;
  authType: GatewayProviderKeyWithCredentials['authType'];
  requiresCredential: boolean;
  priority: number;
  credentialCount: number;
  enabledCredentialCount: number;
  endpoints: GatewayProviderKeyEndpointMatrixCell[];
  modelBindings: GatewayProviderKeyModelBindingMatrixEntry[];
}

export interface GatewayCapabilityMatrix {
  generatedAt: number;
  endpoints: GatewayEndpointMatrixEntry[];
  providers: GatewayProviderCapabilityMatrixEntry[];
  keys: GatewayProviderKeyCapabilityMatrixEntry[];
}

export type GatewayCapabilityMatrixResolver = (input: {
  requestContext: RequestContext;
  includeDisabled?: boolean;
  nowMs?: number;
}) => Promise<GatewayCapabilityMatrix> | GatewayCapabilityMatrix;

interface BuildGatewayCapabilityMatrixInput {
  manifests?: readonly GatewayProviderManifest[];
  keys?: readonly GatewayProviderKeyWithCredentials[];
  nowMs?: number;
}

export interface GatewayRequestCapabilityRequirements {
  endpoint: GatewayProviderEndpoint | null;
  model: string | null;
  features: GatewayProviderFeature[];
}

export function buildGatewayCapabilityMatrix(
  input: BuildGatewayCapabilityMatrixInput = {},
): GatewayCapabilityMatrix {
  const manifests = [...(input.manifests ?? listGatewayProviderManifests())].sort(
    (left, right) =>
      left.priority - right.priority || left.displayName.localeCompare(right.displayName),
  );
  const endpoints = GATEWAY_ENDPOINT_CAPABILITIES.map((capability) => ({
    endpoint: capability.endpoint,
    paths: [...capability.paths],
  }));
  return {
    generatedAt: input.nowMs ?? Date.now(),
    endpoints,
    providers: manifests.map((manifest) => providerMatrixEntry(manifest, endpoints)),
    keys: (input.keys ?? []).map((key) =>
      keyMatrixEntry(
        key,
        manifests.find((manifest) => manifest.provider === (key.driverId || key.provider)) ?? null,
        endpoints,
      ),
    ),
  };
}

export function gatewayRequestCapabilityRequirements(input: {
  path: string;
  requestBodyText: string;
}): GatewayRequestCapabilityRequirements {
  const body = parseJsonRecord(input.requestBodyText);
  return gatewayRequestCapabilityRequirementsFromBody({ path: input.path, body });
}

export function gatewayRequestCapabilityRequirementsFromBody(input: {
  path: string;
  body: Record<string, unknown> | null;
}): GatewayRequestCapabilityRequirements {
  const body = input.body;
  const features = new Set<GatewayProviderFeature>();
  if (booleanField(body, 'stream')) features.add('streaming');
  if (hasTools(body)) features.add('tool-calling');
  const responseFormat = recordField(body, 'response_format');
  if (responseFormat?.type === 'json_object') features.add('json-mode');
  if (responseFormat?.type === 'json_schema' || recordField(responseFormat, 'json_schema')) {
    features.add('structured-outputs');
  }
  if (hasVisionInput(body)) features.add('vision-input');
  if (hasAudioInput(body)) features.add('audio-input');
  if (hasAudioOutput(body)) features.add('audio-output');
  if (demandsReasoningSupport(recordField(body, 'thinking'), reasoningEffortValue(body))) {
    features.add('reasoning');
  }

  return {
    endpoint: gatewayEndpointForPath(input.path),
    model: typeof body?.model === 'string' && body.model.trim() ? body.model.trim() : null,
    features: [...features],
  };
}

/**
 * A disabled reasoning directive (`thinking.type === 'disabled'` or
 * `reasoning_effort === 'off'`) explicitly turns reasoning off. It must not be
 * treated as a request for the `reasoning` capability: doing so filters out
 * providers that do not advertise reasoning even though the caller asked for
 * plain non-reasoning completion. Only an enabled reasoning directive demands the
 * feature; an unknown or absent shape does not.
 */
function reasoningEffortValue(body: Record<string, unknown> | null): string | null {
  const value = body?.reasoning_effort;
  return typeof value === 'string' ? value : null;
}

function demandsReasoningSupport(
  thinking: Record<string, unknown> | null,
  reasoningEffort: string | null,
): boolean {
  if (reasoningEffort != null && reasoningEffort.trim().toLowerCase() !== 'off') return true;
  if (!thinking) return false;
  const type = thinking.type;
  if (typeof type !== 'string' || !type.trim()) return false;
  const normalized = type.trim().toLowerCase();
  return normalized !== 'disabled' && normalized !== 'off';
}

export function gatewayProviderSupportsRequirements(
  manifest: GatewayProviderManifest,
  requirements: GatewayRequestCapabilityRequirements,
): boolean {
  const capability = requirements.endpoint
    ? endpointCapabilityForManifest(manifest, requirements.endpoint)
    : null;
  if (requirements.endpoint && !capability) return false;
  const supportedFeatures = new Set(endpointFeatures(manifest, capability));
  return requirements.features.every((feature) => supportedFeatures.has(feature));
}

function endpointCapabilityForManifest(
  manifest: GatewayProviderManifest,
  endpoint: GatewayProviderEndpoint,
): GatewayProviderEndpointCapability | null {
  return (
    manifest.capabilities.endpoints.find((capability) => capability.endpoint === endpoint) ?? null
  );
}

function endpointFeatures(
  manifest: GatewayProviderManifest,
  capability: GatewayProviderEndpointCapability | null,
): GatewayProviderFeature[] {
  return uniqueFeatures([
    ...(manifest.capabilities.features ?? []),
    ...(capability?.features ?? []),
  ]);
}

function uniqueFeatures(features: readonly GatewayProviderFeature[]): GatewayProviderFeature[] {
  return [...new Set(features)];
}

function providerMatrixEntry(
  manifest: GatewayProviderManifest,
  endpoints: GatewayEndpointMatrixEntry[],
): GatewayProviderCapabilityMatrixEntry {
  return {
    provider: manifest.provider,
    displayName: manifest.displayName,
    priority: manifest.priority,
    openAICompatible: manifest.openAICompatible,
    customBaseUrl: manifest.customBaseUrl ?? false,
    requiresBaseUrl: manifest.requiresBaseUrl ?? false,
    modelPatterns: manifest.modelPatterns.map((pattern) => pattern.source),
    features: uniqueFeatures(manifest.capabilities.features),
    endpoints: endpoints.map((entry) => {
      const capability = endpointCapabilityForManifest(manifest, entry.endpoint);
      return providerEndpointCell(manifest, entry, capability);
    }),
  };
}

function providerEndpointCell(
  manifest: GatewayProviderManifest,
  entry: GatewayEndpointMatrixEntry,
  capability: GatewayProviderEndpointCapability | null,
): GatewayProviderEndpointMatrixCell {
  if (!capability) {
    return {
      endpoint: entry.endpoint,
      status: 'unsupported',
      paths: entry.paths,
      features: [],
      translated: false,
      bridgesTo: null,
      nativeEndpoint: null,
      requestShape: null,
      responseShape: null,
    };
  }
  return {
    endpoint: entry.endpoint,
    status: capability.bridgesTo ? 'bridged' : capability.translated ? 'translated' : 'native',
    paths: [...capability.paths],
    features: endpointFeatures(manifest, capability),
    translated: capability.translated,
    bridgesTo: capability.bridgesTo ?? null,
    nativeEndpoint: capability.nativeEndpoint ?? null,
    requestShape: capability.requestShape ?? null,
    responseShape: capability.responseShape ?? null,
  };
}

function keyMatrixEntry(
  key: GatewayProviderKeyWithCredentials,
  manifest: GatewayProviderManifest | null,
  endpoints: GatewayEndpointMatrixEntry[],
): GatewayProviderKeyCapabilityMatrixEntry {
  const modelBindings = key.modelBindings.map((binding) => ({
    id: binding.id,
    keyId: binding.keyId,
    gatewayModelId: binding.gatewayModelId,
    upstreamModelId: binding.upstreamModelId,
    endpointTypes: [...binding.endpointTypes],
    features: [...binding.features],
    metadata: { ...binding.metadata },
    source: binding.source,
    enabled: binding.enabled,
    contextWindow: binding.contextWindow,
    maxOutputTokens: binding.maxOutputTokens,
    pricingProfileId: binding.pricingProfileId,
    lastSyncedAt: binding.lastSyncedAt,
  }));
  return {
    id: key.id,
    provider: key.provider,
    driverId: key.driverId || key.provider,
    providerKind: key.providerKind ?? 'preset',
    displayName: key.displayName,
    enabled: key.enabled,
    baseUrl: key.baseUrl,
    authType: key.authType,
    requiresCredential: key.authType === 'byok' && key.authScheme?.kind !== 'none',
    priority: key.priority,
    credentialCount: key.credentials.length,
    enabledCredentialCount: key.credentials.filter((credential) => credential.enabled).length,
    endpoints: endpoints.map((entry) => keyEndpointCell(key, manifest, entry)),
    modelBindings,
  };
}

function keyEndpointCell(
  key: GatewayProviderKeyWithCredentials,
  manifest: GatewayProviderManifest | null,
  entry: GatewayEndpointMatrixEntry,
): GatewayProviderKeyEndpointMatrixCell {
  if (!key.enabled) {
    return {
      endpoint: entry.endpoint,
      status: 'disabled',
      bridgesTo: null,
      modelBindingCount: 0,
      features: [],
      sources: [],
    };
  }
  const configuredStatus = key.endpointConfig
    ? endpointConfigSupportStatus(key.endpointConfig, entry.endpoint)
    : null;
  if (configuredStatus === 'unsupported') {
    return {
      endpoint: entry.endpoint,
      status: 'unsupported',
      bridgesTo: null,
      modelBindingCount: 0,
      features: [],
      sources: [],
    };
  }
  const bindingEndpoint =
    key.endpointConfig && configuredStatus === 'bridged'
      ? (endpointConfigBridgeTarget(key.endpointConfig, entry.endpoint) ?? entry.endpoint)
      : entry.endpoint;
  const explicit = key.modelBindings.filter(
    (binding) =>
      binding.enabled &&
      (binding.endpointTypes.length === 0 || binding.endpointTypes.includes(bindingEndpoint)),
  );
  if (explicit.length > 0) {
    return {
      endpoint: entry.endpoint,
      status: configuredStatus === 'bridged' ? 'bridged' : 'available',
      bridgesTo:
        key.endpointConfig && configuredStatus === 'bridged'
          ? endpointConfigBridgeTarget(key.endpointConfig, entry.endpoint)
          : null,
      modelBindingCount: explicit.length,
      features: uniqueFeatures(explicit.flatMap((binding) => binding.features)),
      sources: [...new Set(explicit.map((binding) => binding.source))],
    };
  }

  const manifestCapability = manifest
    ? endpointCapabilityForManifest(manifest, entry.endpoint)
    : null;
  if (!manifestCapability) {
    return {
      endpoint: entry.endpoint,
      status: 'unsupported',
      bridgesTo: null,
      modelBindingCount: 0,
      features: [],
      sources: [],
    };
  }
  return {
    endpoint: entry.endpoint,
    status:
      configuredStatus === 'bridged'
        ? 'bridged'
        : manifestCapability.bridgesTo
          ? 'bridged'
          : manifestCapability.translated
            ? 'translated'
            : 'native',
    bridgesTo:
      key.endpointConfig && configuredStatus === 'bridged'
        ? endpointConfigBridgeTarget(key.endpointConfig, entry.endpoint)
        : (manifestCapability.bridgesTo ?? null),
    modelBindingCount: null,
    features: manifest ? endpointFeatures(manifest, manifestCapability) : [],
    sources: ['preset_manifest'],
  };
}

function hasTools(body: Record<string, unknown> | null): boolean {
  return (
    arrayField(body, 'tools').length > 0 ||
    arrayField(body, 'functions').length > 0 ||
    typeof body?.tool_choice === 'string' ||
    recordField(body, 'tool_choice') !== null
  );
}

function hasVisionInput(body: Record<string, unknown> | null): boolean {
  return (
    containsContentType(body?.messages, new Set(['image_url', 'input_image', 'image'])) ||
    containsContentType(body?.input, new Set(['input_image', 'image_url', 'image']))
  );
}

function hasAudioInput(body: Record<string, unknown> | null): boolean {
  return (
    containsContentType(body?.messages, new Set(['input_audio', 'audio'])) ||
    containsContentType(body?.input, new Set(['input_audio', 'audio']))
  );
}

function hasAudioOutput(body: Record<string, unknown> | null): boolean {
  const modalities = arrayField(body, 'modalities');
  return modalities.includes('audio') || recordField(body, 'audio') !== null;
}

function containsContentType(value: unknown, types: Set<string>): boolean {
  if (Array.isArray(value)) return value.some((item) => containsContentType(item, types));
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.type === 'string' && types.has(record.type)) return true;
  return Object.values(record).some((entry) => containsContentType(entry, types));
}

/**
 * Field accessors over a request body. They compose the shared JSON readers so
 * that "is this a record" and "is this an array" are answered the same way as
 * everywhere else in the gateway.
 */
function recordField(value: unknown, field: string): Record<string, unknown> | null {
  return recordValue(recordValue(value)?.[field]);
}

function arrayField(value: unknown, field: string): unknown[] {
  return arrayValue(recordValue(value)?.[field]);
}

function booleanField(value: unknown, field: string): boolean {
  return Boolean(recordValue(value)?.[field]);
}
