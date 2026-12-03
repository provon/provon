import { GATEWAY_ENDPOINT_CAPABILITIES } from '@provon/gateway/providers/endpoints';
import { GATEWAY_PROVIDER_FEATURES } from '@provon/gateway/providers/types';
import type { GatewayCircuitBreakerPolicy } from '@provon/gateway/attempt/circuit-breaker';
import type { GatewayFallbackPolicy } from '@provon/gateway/attempt/fallback-policy';
import type { GatewayRetryPolicy } from '@provon/gateway/attempt/retry-policy';
import type {
  GatewayProviderEndpoint,
  GatewayProviderFeature,
  GatewayUpstreamAuthType,
} from '@provon/gateway/providers/types';
import {
  getGatewayProviderManifest,
  normalizeProviderName,
  type GatewayProviderManifestRegistry,
} from '@provon/gateway/providers/manifest-registry';
import { jsonErrorResponse } from '../../http/hono/responses.js';
import { isRecord, stringArrayField } from '../../http/request/payload.js';

export {
  isRecord,
  optionalQuery,
  optionalString,
  readJsonObject,
  requiredStringValue,
  stringArrayField,
} from '../../http/request/payload.js';

const GATEWAY_ENDPOINTS = new Set<GatewayProviderEndpoint>(
  GATEWAY_ENDPOINT_CAPABILITIES.map((entry) => entry.endpoint),
);
const GATEWAY_FEATURES = new Set<GatewayProviderFeature>(GATEWAY_PROVIDER_FEATURES);

export function booleanField(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function integerField(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function nullableIntegerField(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  return Math.max(min, Math.min(max, value));
}

export function authTypeField(): GatewayUpstreamAuthType {
  return 'byok';
}

export function gatewayEndpointArrayField(value: unknown): GatewayProviderEndpoint[] {
  return stringArrayField(value).filter((entry): entry is GatewayProviderEndpoint =>
    GATEWAY_ENDPOINTS.has(entry as GatewayProviderEndpoint),
  );
}

export function gatewayFeatureArrayField(value: unknown): GatewayProviderFeature[] {
  return stringArrayField(value).filter((entry): entry is GatewayProviderFeature =>
    GATEWAY_FEATURES.has(entry as GatewayProviderFeature),
  );
}

export function recordField(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export function gatewayFallbackPolicyField(value: unknown): GatewayFallbackPolicy | null {
  return isRecord(value) ? (value as unknown as GatewayFallbackPolicy) : null;
}

export function gatewayRetryPolicyField(value: unknown): GatewayRetryPolicy | null {
  return isRecord(value) ? (value as unknown as GatewayRetryPolicy) : null;
}

export function gatewayCircuitBreakerPolicyField(
  value: unknown,
): GatewayCircuitBreakerPolicy | null {
  return isRecord(value) ? (value as unknown as GatewayCircuitBreakerPolicy) : null;
}

export function stringRecordField(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

export function normalizeProviderField(
  value: unknown,
  providerRegistry: GatewayProviderManifestRegistry | undefined,
): string | Response {
  const provider = providerRegistry
    ? providerRegistry.normalize(String(value ?? ''))
    : normalizeProviderName(String(value ?? ''));
  if (!provider) {
    return jsonErrorResponse(400, 'GATEWAY_PROVIDER_REQUIRED', 'provider is required.');
  }
  if (!(providerRegistry?.manifest(provider) ?? getGatewayProviderManifest(provider))) {
    return jsonErrorResponse(
      400,
      'GATEWAY_PROVIDER_UNKNOWN',
      `Unknown Gateway provider: ${provider}`,
    );
  }
  return provider;
}
