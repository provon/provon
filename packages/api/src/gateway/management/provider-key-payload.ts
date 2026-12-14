import {
  assertAllowedGatewayEndpointConfig,
  assertAllowedGatewayProviderBaseUrl,
  type GatewayBaseUrlPolicy,
} from '@provon/gateway/providers/base-url-policy';
import {
  getGatewayProviderManifest,
  type GatewayProviderManifestRegistry,
} from '@provon/gateway/providers/manifest-registry';
import { assertValidEndpointBridges } from '@provon/gateway/providers/endpoint-config';
import {
  GatewayProviderKeyManagementStore,
  GatewayProviderKeyModelBindingSource,
} from '@provon/gateway/providers/keys';
import type {
  GatewayProviderAuthScheme,
  GatewayProviderEndpoint,
  GatewayProviderEndpointBridges,
  GatewayProviderEndpointConfig,
} from '@provon/gateway/providers/types';
import { jsonErrorResponse } from '../../http/hono/responses.js';
import {
  authTypeField,
  booleanField,
  gatewayCircuitBreakerPolicyField,
  gatewayEndpointArrayField,
  gatewayFallbackPolicyField,
  gatewayFeatureArrayField,
  gatewayRetryPolicyField,
  integerField,
  nullableIntegerField,
  normalizeProviderField,
  optionalString,
  recordField,
  requiredStringValue,
  stringRecordField,
} from './fields.js';

// Provider ids become URL segments under /providers, so the Workbench's static
// provider inventory routes must not be claimable by custom providers.
const RESERVED_CUSTOM_PROVIDER_IDS = new Set(['decision-models']);

export function normalizeCreateProviderKeyPayload(
  payload: Record<string, unknown>,
  providerRegistry: GatewayProviderManifestRegistry | undefined,
) {
  const providerKind =
    payload.providerKind === 'custom' ? ('custom' as const) : ('preset' as const);
  const provider =
    providerKind === 'custom'
      ? customProviderId(payload.provider)
      : normalizeProviderField(payload.provider, providerRegistry);
  if (provider instanceof Response) return provider;
  const driverId =
    providerKind === 'custom'
      ? normalizeProviderField(payload.driverId ?? 'openai-compatible', providerRegistry)
      : provider;
  if (driverId instanceof Response) return driverId;
  const displayName = requiredStringValue(payload.displayName, 'displayName');
  if (displayName instanceof Response) return displayName;
  const endpointConfig = gatewayEndpointConfigField(payload.endpointConfig);
  if (endpointConfig instanceof Response) return endpointConfig;
  const authScheme = gatewayAuthSchemeField(payload.authScheme);
  if (authScheme instanceof Response) return authScheme;
  return {
    provider,
    driverId,
    providerKind,
    displayName,
    enabled: booleanField(payload.enabled, true),
    baseUrl: optionalString(payload.baseUrl),
    endpointConfig,
    authScheme,
    authType: authTypeField(),
    priority: integerField(payload.priority, 0, -1_000_000, 1_000_000),
    timeoutMs: nullableIntegerField(payload.timeoutMs, 1, 600_000),
    fallbackPolicy: gatewayFallbackPolicyField(payload.fallbackPolicy),
    retryPolicy: gatewayRetryPolicyField(payload.retryPolicy),
    circuitBreakerPolicy: gatewayCircuitBreakerPolicyField(payload.circuitBreakerPolicy),
    headerOverrides: stringRecordField(payload.headerOverrides),
  };
}

export function normalizeCreateKeyPayload(
  payload: Record<string, unknown>,
  providerRegistry: GatewayProviderManifestRegistry | undefined,
) {
  const key = normalizeCreateProviderKeyPayload(payload, providerRegistry);
  if (key instanceof Response) return key;
  return {
    key,
    provider: key.provider,
    baseUrl: key.baseUrl,
    apiKey: optionalString(payload.apiKey) ?? undefined,
  };
}

export function normalizeUpdateProviderKeyPayload(
  payload: Record<string, unknown>,
  providerRegistry: GatewayProviderManifestRegistry | undefined,
) {
  const provider =
    payload.provider === undefined
      ? undefined
      : normalizeProviderField(payload.provider, providerRegistry);
  if (provider instanceof Response) return provider;
  const displayName =
    payload.displayName === undefined
      ? undefined
      : requiredStringValue(payload.displayName, 'displayName');
  if (displayName instanceof Response) return displayName;
  const endpointConfig =
    payload.endpointConfig === undefined
      ? undefined
      : gatewayEndpointConfigField(payload.endpointConfig);
  if (endpointConfig instanceof Response) return endpointConfig;
  const authScheme =
    payload.authScheme === undefined ? undefined : gatewayAuthSchemeField(payload.authScheme);
  if (authScheme instanceof Response) return authScheme;
  return {
    ...(provider ? { provider } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(payload.enabled !== undefined ? { enabled: Boolean(payload.enabled) } : {}),
    ...(payload.baseUrl !== undefined ? { baseUrl: optionalString(payload.baseUrl) } : {}),
    ...(endpointConfig !== undefined ? { endpointConfig } : {}),
    ...(authScheme !== undefined ? { authScheme } : {}),
    ...(payload.authType !== undefined ? { authType: authTypeField() } : {}),
    ...(payload.priority !== undefined
      ? { priority: integerField(payload.priority, 0, -1_000_000, 1_000_000) }
      : {}),
    ...(payload.timeoutMs !== undefined
      ? { timeoutMs: nullableIntegerField(payload.timeoutMs, 1, 600_000) }
      : {}),
    ...(payload.fallbackPolicy !== undefined
      ? { fallbackPolicy: gatewayFallbackPolicyField(payload.fallbackPolicy) }
      : {}),
    ...(payload.retryPolicy !== undefined
      ? { retryPolicy: gatewayRetryPolicyField(payload.retryPolicy) }
      : {}),
    ...(payload.circuitBreakerPolicy !== undefined
      ? { circuitBreakerPolicy: gatewayCircuitBreakerPolicyField(payload.circuitBreakerPolicy) }
      : {}),
    ...(payload.headerOverrides !== undefined
      ? { headerOverrides: stringRecordField(payload.headerOverrides) }
      : {}),
  };
}

export function normalizeUpdateKeyPayload(
  payload: Record<string, unknown>,
  providerRegistry: GatewayProviderManifestRegistry | undefined,
) {
  const key = normalizeUpdateProviderKeyPayload(payload, providerRegistry);
  if (key instanceof Response) return key;
  return {
    key,
    apiKey: optionalString(payload.apiKey) ?? undefined,
  };
}

export function withoutUndefinedProvider<T extends { provider?: string }>(
  input: T,
): Omit<T, 'provider'> {
  const { provider: _provider, ...rest } = input;
  return rest;
}

export function normalizeCapabilityPayload(payload: Record<string, unknown>) {
  const gatewayModelId = requiredStringValue(payload.gatewayModelId, 'gatewayModelId');
  if (gatewayModelId instanceof Response) return gatewayModelId;
  const source: GatewayProviderKeyModelBindingSource =
    payload.source === 'upstream_sync' || payload.source === 'preset_manifest'
      ? payload.source
      : 'manual';
  // Absent endpoint scope defaults to the canonical chat endpoint. An explicit
  // empty array remains the advanced "all endpoints" wildcard; collapsing both
  // into [] lets a quick-add write accidentally become eligible for decisions.
  const endpointTypes: GatewayProviderEndpoint[] = Object.prototype.hasOwnProperty.call(
    payload,
    'endpointTypes',
  )
    ? gatewayEndpointArrayField(payload.endpointTypes)
    : ['chat-completions'];
  return {
    bindingId: optionalString(payload.bindingId ?? payload.capabilityId) ?? undefined,
    gatewayModelId,
    upstreamModelId: optionalString(payload.upstreamModelId) ?? undefined,
    endpointTypes,
    features: gatewayFeatureArrayField(payload.features),
    metadata: recordField(payload.metadata) ?? {},
    source,
    enabled: booleanField(payload.enabled, true),
    contextWindow: nullableIntegerField(payload.contextWindow, 1, 10_000_000),
    maxOutputTokens: nullableIntegerField(payload.maxOutputTokens, 1, 10_000_000),
    pricingProfileId: optionalString(payload.pricingProfileId),
    lastSyncedAt: nullableIntegerField(payload.lastSyncedAt, 1, Number.MAX_SAFE_INTEGER),
  };
}

export async function validateKeyBaseUrl(
  provider: string | undefined,
  baseUrl: string | null | undefined,
  policy: GatewayBaseUrlPolicy | undefined,
  providerRegistry: GatewayProviderManifestRegistry | undefined,
  options: { requireWhenMissing?: boolean } = {},
): Promise<Response | null> {
  if (!provider) return null;
  const manifest = providerRegistry?.manifest(provider) ?? getGatewayProviderManifest(provider);
  if (!baseUrl) {
    return options.requireWhenMissing && manifest?.requiresBaseUrl
      ? jsonErrorResponse(
          400,
          'GATEWAY_PROVIDER_KEY_BASE_URL_REQUIRED',
          `${manifest.displayName} requires an endpoint override.`,
        )
      : null;
  }
  try {
    await assertAllowedGatewayProviderBaseUrl(provider, baseUrl, {
      ...(policy ?? {}),
      ...(providerRegistry ? { providerRegistry } : {}),
    });
    return null;
  } catch (err) {
    return jsonErrorResponse(
      400,
      'GATEWAY_PROVIDER_KEY_BASE_URL_REJECTED',
      err instanceof Error ? err.message : 'Base URL is not allowed.',
    );
  }
}

export async function validateKeyEndpointConfig(
  driverId: string | undefined,
  endpointConfig: GatewayProviderEndpointConfig | null | undefined,
  policy: GatewayBaseUrlPolicy | undefined,
  providerRegistry: GatewayProviderManifestRegistry | undefined,
): Promise<Response | null> {
  if (!driverId || !endpointConfig) return null;
  try {
    await assertAllowedGatewayEndpointConfig(driverId, endpointConfig, {
      ...(policy ?? {}),
      ...(providerRegistry ? { providerRegistry } : {}),
    });
    return null;
  } catch (err) {
    return jsonErrorResponse(
      400,
      'GATEWAY_PROVIDER_ENDPOINT_REJECTED',
      err instanceof Error ? err.message : 'Endpoint configuration is not allowed.',
    );
  }
}

function customProviderId(value: unknown): string | Response {
  const providerId = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!/^[a-z][a-z0-9-]{1,62}$/.test(providerId)) {
    return jsonErrorResponse(
      400,
      'GATEWAY_PROVIDER_ID_INVALID',
      'provider must be 2-63 lowercase letters, numbers, or hyphens.',
    );
  }
  if (RESERVED_CUSTOM_PROVIDER_IDS.has(providerId) || getGatewayProviderManifest(providerId)) {
    return jsonErrorResponse(
      409,
      'GATEWAY_PROVIDER_ID_RESERVED',
      `Gateway provider id "${providerId}" is reserved.`,
    );
  }
  return providerId;
}

function gatewayEndpointConfigField(
  value: unknown,
): GatewayProviderEndpointConfig | null | Response {
  if (value === undefined || value === null) return null;
  const config = recordField(value);
  if (!config || (config.mode !== 'base-url' && config.mode !== 'exact-url')) {
    return jsonErrorResponse(
      400,
      'GATEWAY_PROVIDER_ENDPOINT_CONFIG_INVALID',
      'endpointConfig.mode must be "base-url" or "exact-url".',
    );
  }
  const endpointBridges = gatewayEndpointBridgesField(config.endpointBridges);
  if (endpointBridges instanceof Response) return endpointBridges;
  if (config.mode === 'base-url') {
    const baseUrl = requiredStringValue(config.baseUrl, 'endpointConfig.baseUrl');
    if (baseUrl instanceof Response) return baseUrl;
    const enabledEndpoints = gatewayEndpointArrayField(config.enabledEndpoints);
    if (enabledEndpoints.length === 0) {
      return jsonErrorResponse(
        400,
        'GATEWAY_PROVIDER_ENDPOINTS_REQUIRED',
        'Select at least one enabled endpoint.',
      );
    }
    return validatedEndpointConfig({
      mode: 'base-url',
      baseUrl,
      enabledEndpoints,
      ...(endpointBridges ? { endpointBridges } : {}),
    });
  }

  const urls = recordField(config.endpointUrls);
  const endpointUrls = Object.fromEntries(
    Object.entries(urls ?? {})
      .filter(
        (entry): entry is [GatewayProviderEndpoint, string] =>
          gatewayEndpointArrayField([entry[0]]).length === 1 &&
          typeof entry[1] === 'string' &&
          entry[1].trim().length > 0,
      )
      .map(([endpoint, url]) => [endpoint, url.trim()]),
  );
  if (Object.keys(endpointUrls).length === 0) {
    return jsonErrorResponse(
      400,
      'GATEWAY_PROVIDER_ENDPOINTS_REQUIRED',
      'Configure at least one exact endpoint URL.',
    );
  }
  return validatedEndpointConfig({
    mode: 'exact-url',
    endpointUrls,
    ...(endpointBridges ? { endpointBridges } : {}),
  });
}

function gatewayEndpointBridgesField(
  value: unknown,
): GatewayProviderEndpointBridges | undefined | Response {
  if (value === undefined || value === null) return undefined;
  const bridges = recordField(value);
  if (!bridges) {
    return invalidEndpointConfig('endpointConfig.endpointBridges must be an object.');
  }
  const normalized: GatewayProviderEndpointBridges = {};
  for (const [source, target] of Object.entries(bridges)) {
    const sourceEndpoint = gatewayEndpointArrayField([source])[0];
    const targetEndpoint = gatewayEndpointArrayField([target])[0];
    if (!sourceEndpoint || !targetEndpoint) {
      return invalidEndpointConfig(
        `Invalid Gateway endpoint bridge "${source}" -> "${String(target)}".`,
      );
    }
    normalized[sourceEndpoint] = targetEndpoint;
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function validatedEndpointConfig(
  config: GatewayProviderEndpointConfig,
): GatewayProviderEndpointConfig | Response {
  try {
    assertValidEndpointBridges(config);
    return config;
  } catch (error) {
    return invalidEndpointConfig(
      error instanceof Error ? error.message : 'Invalid Gateway endpoint bridge.',
    );
  }
}

function invalidEndpointConfig(message: string): Response {
  return jsonErrorResponse(400, 'GATEWAY_PROVIDER_ENDPOINT_CONFIG_INVALID', message);
}

function gatewayAuthSchemeField(value: unknown): GatewayProviderAuthScheme | null | Response {
  if (value === undefined || value === null) return null;
  const auth = recordField(value);
  if (!auth || !['none', 'bearer', 'header'].includes(String(auth.kind))) {
    return jsonErrorResponse(
      400,
      'GATEWAY_PROVIDER_AUTH_SCHEME_INVALID',
      'authScheme.kind must be "none", "bearer", or "header".',
    );
  }
  if (auth.kind === 'header') {
    const name = requiredStringValue(auth.name, 'authScheme.name');
    if (name instanceof Response) return name;
    if (['host', 'content-length', 'cookie'].includes(name.toLowerCase())) {
      return jsonErrorResponse(
        400,
        'GATEWAY_PROVIDER_AUTH_HEADER_REJECTED',
        `Authentication header "${name}" is not allowed.`,
      );
    }
    return { kind: 'header', name };
  }
  return { kind: auth.kind as 'none' | 'bearer' };
}

export async function readProviderKey(
  manager: GatewayProviderKeyManagementStore,
  input: {
    organizationId: string;
    projectId: string;
    keyId: string;
  },
) {
  const keys = await manager.list({
    organizationId: input.organizationId,
    projectId: input.projectId,
    includeDisabled: true,
  });
  const key = keys.find((entry) => entry.id === input.keyId);
  if (!key) {
    throw new Error('Gateway Provider Key was not found');
  }
  return key;
}
