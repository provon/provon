import { GATEWAY_ENDPOINT_CAPABILITIES } from '@provon/gateway/providers/endpoints';
import type {
  GatewayProviderEndpoint,
  GatewayProviderFeature,
} from '@provon/gateway/providers/types';
import { jsonErrorResponse } from '../../http/hono/responses.js';
import { optionalQuery } from './fields.js';

export const GATEWAY_MODEL_SELECTION_FEATURES = new Set<GatewayProviderFeature>([
  'streaming',
  'tool-calling',
  'parallel-tool-calls',
  'json-mode',
  'structured-outputs',
  'reasoning',
  'vision-input',
  'audio-input',
  'audio-output',
  'prompt-caching',
  'cache-read',
  'cache-write',
  'reasoning-tokens',
  'usage-metadata',
  'native-passthrough',
  'custom-base-url',
]);

export function parseModelSelectionEndpoint(
  value: string | undefined,
): GatewayProviderEndpoint | null | Response {
  const endpoint = optionalQuery(value);
  if (!endpoint) return null;
  if (GATEWAY_ENDPOINT_CAPABILITIES.some((capability) => capability.endpoint === endpoint)) {
    return endpoint as GatewayProviderEndpoint;
  }
  return jsonErrorResponse(
    400,
    'GATEWAY_MODEL_SELECTION_ENDPOINT_UNKNOWN',
    `Unknown Gateway endpoint: ${endpoint}`,
  );
}

export function parseModelSelectionFeatures(
  value: string | undefined,
): GatewayProviderFeature[] | Response {
  const text = optionalQuery(value);
  if (!text) return [];
  const features = text
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const unknown = features.find(
    (feature) => !GATEWAY_MODEL_SELECTION_FEATURES.has(feature as GatewayProviderFeature),
  );
  if (unknown) {
    return jsonErrorResponse(
      400,
      'GATEWAY_MODEL_SELECTION_FEATURE_UNKNOWN',
      `Unknown Gateway feature: ${unknown}`,
    );
  }
  return features as GatewayProviderFeature[];
}

export function endpointPath(endpoint: GatewayProviderEndpoint): string {
  return (
    GATEWAY_ENDPOINT_CAPABILITIES.find((capability) => capability.endpoint === endpoint)
      ?.paths[0] ?? '/chat/completions'
  );
}
