import { classifyProviderError } from '../attempt/error-classification.js';
import type { GatewayAttempt } from '../attempt/types.js';
import { assertAllowedGatewayOutboundUrl } from './base-url-policy.js';
import {
  defaultGatewayProviderManifestRegistry,
  type GatewayProviderManifestRegistry,
} from './manifest-registry.js';
import type { GatewayProviderAuthScheme } from './types.js';

/** A model id returned by an upstream provider's list-models endpoint. */
export interface DiscoveredProviderModel {
  /** Normalized upstream model id (provider prefix removed where applicable). */
  id: string;
  /** Optional human-readable name when the provider supplies one. */
  label?: string;
}

export type ProviderModelDiscoveryStyle = 'openai' | 'anthropic' | 'gemini';

export interface DiscoverProviderModelsInput {
  /** Provider id, used for manifest lookup and outbound policy. */
  provider?: string;
  /** Driver id; defaults to provider. Determines the discovery protocol. */
  driverId?: string;
  authScheme?: GatewayProviderAuthScheme | null;
  /**
   * Resolved upstream base URL (already versioned, e.g.
   * `https://api.openai.com/v1`). When omitted the manifest default is used.
   */
  baseUrl?: string | null;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  providerRegistry?: GatewayProviderManifestRegistry;
  baseUrlPolicy?: Parameters<typeof assertAllowedGatewayOutboundUrl>[2];
}

export interface DiscoverProviderModelsResult {
  ok: boolean;
  status: number | null;
  models: DiscoveredProviderModel[];
  error: string | null;
  errorCategory: string | null;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const ANTHROPIC_VERSION = '2023-06-01';

/**
 * Lists the models an upstream credential can see. The curated catalog is not
 * involved: this lets newly released models become usable without a Provon
 * release. Discovery is read-only and never enables anything by itself.
 */
export async function discoverProviderModels(
  input: DiscoverProviderModelsInput,
): Promise<DiscoverProviderModelsResult> {
  const registry = input.providerRegistry ?? defaultGatewayProviderManifestRegistry;
  const driverId = input.driverId ?? input.provider ?? 'openai-compatible';
  const style = resolveDiscoveryStyle(driverId, input.authScheme);
  const baseUrl = resolveBaseUrl(input, registry, driverId);
  if (!baseUrl) {
    return failure(null, 'Provider base URL is not configured.', null);
  }

  const candidates = buildModelUrls(style, baseUrl);
  const headers = buildAuthHeaders(style, input.authScheme, input.apiKey ?? '');
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let lastResponse: Response | null = null;
  let lastBody = '';
  let lastStatus: number | null = null;

  for (const candidate of candidates) {
    const url = withQueryAuth(candidate, input.authScheme, input.apiKey ?? '');
    const attempt = buildPolicyAttempt(input.provider ?? driverId, driverId, input.authScheme);
    try {
      await assertAllowedGatewayOutboundUrl(attempt, url, {
        ...(input.baseUrlPolicy ?? {}),
        providerRegistry: registry,
      });
    } catch (error) {
      return failure(
        null,
        error instanceof Error ? error.message : 'Blocked upstream URL.',
        'policy_denied',
      );
    }

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError';
      return failure(
        null,
        error instanceof Error ? error.message : 'Model discovery request failed.',
        aborted ? 'upstream_timeout' : 'network_error',
      );
    }

    lastResponse = response;
    lastStatus = response.status;
    lastBody = await response.text().catch(() => '');

    // A missing /models on an unversioned base may be resolved by the /v1
    // fallback candidate; only 404 triggers the next candidate.
    if (
      response.status === 404 &&
      candidates.length > 1 &&
      candidate !== candidates[candidates.length - 1]
    ) {
      continue;
    }
    break;
  }

  if (!lastResponse) {
    return failure(null, 'Model discovery did not return a response.', null);
  }

  if (!lastResponse.ok) {
    const classification = classifyProviderError({
      provider: input.provider ?? driverId,
      status: lastStatus ?? lastResponse.status,
      bodyText: lastBody.slice(0, 500),
      headers: lastResponse.headers,
    });
    return failure(
      lastStatus,
      lastBody.slice(0, 500) || `Upstream returned ${lastStatus ?? lastResponse.status}.`,
      classification?.category ?? null,
    );
  }

  try {
    const parsed: unknown = JSON.parse(lastBody || '{}');
    return {
      ok: true,
      status: lastStatus,
      models: parseModelList(style, parsed),
      error: null,
      errorCategory: null,
    };
  } catch {
    return failure(lastStatus, 'Upstream model list was not valid JSON.', 'invalid_response');
  }
}

function resolveDiscoveryStyle(
  driverId: string,
  authScheme: GatewayProviderAuthScheme | null | undefined,
): ProviderModelDiscoveryStyle {
  const normalizedDriver = driverId.toLowerCase();
  if (normalizedDriver === 'anthropic' || authScheme?.kind === 'anthropic') return 'anthropic';
  if (
    normalizedDriver === 'gemini' ||
    (authScheme?.kind === 'header' && /google|gemini/i.test(authScheme.name))
  ) {
    return 'gemini';
  }
  return 'openai';
}

function resolveBaseUrl(
  input: DiscoverProviderModelsInput,
  registry: GatewayProviderManifestRegistry,
  driverId: string,
): string | null {
  const explicit = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
  if (explicit) return explicit.replace(/\/+$/, '');
  const manifest = registry.manifest(driverId);
  return manifest?.defaultBaseUrl?.replace(/\/+$/, '') ?? null;
}

function buildModelUrls(style: ProviderModelDiscoveryStyle, baseUrl: string): string[] {
  const root = baseUrl.replace(/\/+$/, '');
  if (style === 'anthropic') {
    // Manifest default already ends in /v1; tolerate a bare origin too.
    return [/\/v\d+$/.test(root) ? `${root}/models` : `${root}/v1/models`];
  }
  if (style === 'gemini') {
    return [/\/v\d+[a-z0-9]*$/i.test(root) ? `${root}/models` : `${root}/v1beta/models`];
  }
  const direct = `${root}/models`;
  // OpenAI-compatible hosts normally version the base (/v1). For a bare origin
  // also try the conventional /v1/models when the direct path 404s.
  if (/\/v\d+[a-z0-9]*$/i.test(root)) return [direct];
  return [direct, `${root}/v1/models`];
}

function buildAuthHeaders(
  style: ProviderModelDiscoveryStyle,
  scheme: GatewayProviderAuthScheme | null | undefined,
  apiKey: string,
): Headers {
  const headers = new Headers();
  const extra = scheme?.headers ?? {};
  for (const [key, value] of Object.entries(extra)) headers.set(key, value);

  if (style === 'anthropic') {
    if (apiKey) headers.set('x-api-key', apiKey);
    headers.set('anthropic-version', ANTHROPIC_VERSION);
    return headers;
  }

  if (scheme?.kind === 'none') return headers;

  if (scheme?.kind === 'header') {
    if (apiKey) headers.set(scheme.name, apiKey);
    return headers;
  }
  if (scheme?.kind === 'query') {
    // Query auth is appended to the URL; nothing to set here.
    return headers;
  }
  // bearer (default) and unknown schemes.
  if (apiKey) headers.set('Authorization', `Bearer ${apiKey}`);
  return headers;
}

function withQueryAuth(
  url: string,
  scheme: GatewayProviderAuthScheme | null | undefined,
  apiKey: string,
): string {
  if (scheme?.kind !== 'query' || !apiKey) return url;
  const parsed = new URL(url);
  parsed.searchParams.set(scheme.name, apiKey);
  return parsed.toString();
}

function buildPolicyAttempt(
  provider: string,
  driverId: string,
  authScheme: GatewayProviderAuthScheme | null | undefined,
): GatewayAttempt {
  return {
    index: 0,
    source: `${provider}/${driverId}/model-discovery`,
    authType: 'byok',
    provider,
    upstream: {
      provider,
      driverId,
      apiKey: '',
      authType: 'byok',
      endpointConfig: undefined,
      authScheme: authScheme ?? { kind: 'bearer' },
    },
    requestedModel: '',
    gatewayModel: '',
    upstreamModel: '',
    path: '/models',
    priority: 0,
    circuitKey: `model-discovery:${provider}`,
  };
}

function parseModelList(
  style: ProviderModelDiscoveryStyle,
  parsed: unknown,
): DiscoveredProviderModel[] {
  if (!parsed || typeof parsed !== 'object') return [];
  const record = parsed as Record<string, unknown>;

  if (style === 'gemini') {
    const models = Array.isArray(record.models) ? record.models : [];
    return models
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return null;
        const item = entry as Record<string, unknown>;
        const name = typeof item.name === 'string' ? item.name : '';
        const id = name.replace(/^models\//, '');
        if (!id) return null;
        return { id, ...(typeof item.displayName === 'string' ? { label: item.displayName } : {}) };
      })
      .filter((item): item is DiscoveredProviderModel => item !== null);
  }

  const data = Array.isArray(record.data) ? record.data : [];
  return data
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const item = entry as Record<string, unknown>;
      const id = typeof item.id === 'string' ? item.id : '';
      if (!id) return null;
      const label =
        typeof item.display_name === 'string'
          ? item.display_name
          : typeof item.name === 'string'
            ? item.name
            : undefined;
      return { id, ...(label ? { label } : {}) };
    })
    .filter((item): item is DiscoveredProviderModel => item !== null);
}

function failure(
  status: number | null,
  error: string,
  errorCategory: string | null,
): DiscoverProviderModelsResult {
  return { ok: false, status, models: [], error, errorCategory };
}
