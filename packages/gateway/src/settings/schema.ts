import { normalizeGatewayProviderBaseUrl } from '../providers/base-url-policy.js';
import {
  normalizeGatewayModelPolicyRules,
  type GatewayModelPolicyRule,
} from '../routing/model-policy.js';
import {
  defaultGatewayProviderManifestRegistry,
  type GatewayProviderManifestRegistry,
} from '../providers/manifest-registry.js';
import { parseJsonRecord } from '../http/json.js';
import { normalizeGatewayPluginConfigs, type GatewayPluginConfig } from './plugins.js';
import type { GatewayCircuitBreakerPolicy } from '../attempt/circuit-breaker.js';
import type { GatewayFallbackPolicy } from '../attempt/fallback-policy.js';
import type { GatewayRetryPolicy } from '../attempt/retry-policy.js';
import type {
  GatewayLoadBalancePolicy,
  GatewayLoadBalanceStrategy,
} from '../routing/load-balance.js';
import type {
  GatewayRoutingHealthFilter,
  GatewayRoutingPolicy,
  GatewayRoutingScoreKey,
  GatewayRoutingScorerStrategy,
} from '../routing/planner.js';
import type { GatewayAutoRouterConfig } from '../routing/types.js';
import {
  DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS,
  defaultGatewayTraceCaptureConfig,
  type GatewayTraceCaptureConfig,
  type GatewayTraceCaptureFilter,
  type GatewayTraceCaptureMode,
} from '../telemetry/trace-capture.js';

export interface GatewayProviderConfig {
  provider: string;
  enabled: boolean;
  baseUrl?: string;
  headers?: Record<string, string>;
  /** Per-request upstream timeout in milliseconds. Omit to leave requests untimed. */
  timeoutMs?: number;
  fallbackPolicy?: GatewayFallbackPolicy;
  retryPolicy?: GatewayRetryPolicy;
  circuitBreakerPolicy?: GatewayCircuitBreakerPolicy;
  loadBalance?: GatewayLoadBalancePolicy;
  routingPolicy?: GatewayRoutingPolicy;
}

export interface GatewayIntegrationConfig {
  providers: GatewayProviderConfig[];
  observability?: GatewayObservabilityConfig;
  plugins?: GatewayPluginConfig[];
  routingPolicy?: GatewayRoutingPolicy;
  /**
   * Rules for plain model names such as `gpt-4o`. Each rule pins a primary
   * Provider Key, same-model fallbacks, and explicit model substitutions.
   */
  modelPolicies?: GatewayModelPolicyRule[];
  /**
   * Auto Router is invoked explicitly with `model: "auto"`. It selects
   * a concrete provider/model pair from configured Provider Key capabilities.
   * It is on unless a project persists `enabled: false`, so a configured chat
   * model is enough for Auto routes to resolve.
   */
  autoRouter?: GatewayAutoRouterConfig;
}

/**
 * Whether Auto Router handles `model: "auto"` for a project config. An omitted
 * config keeps the default on; only an explicit `enabled: false` turns it off.
 */
export function gatewayAutoRouterEnabled(
  config: Pick<GatewayIntegrationConfig, 'autoRouter'> | null | undefined,
): boolean {
  return config?.autoRouter?.enabled !== false;
}

export interface GatewayObservabilityConfig {
  /** Controls which gateway requests are persisted into the project's trace store. */
  traceCapture: GatewayTraceCaptureConfig;
}

export interface GatewayProviderSecret {
  apiKey: string;
  secretKey?: string | null;
  headers?: Record<string, string>;
  /**
   * Additional API keys used for load balancing alongside {@link apiKey}.
   * Empty or omitted when only a single credential is configured.
   */
  additionalApiKeys?: string[];
}

export interface GatewayIntegrationSecret {
  providers: Record<string, GatewayProviderSecret>;
}

export interface GatewaySettingsRecord<TConfig = GatewayIntegrationConfig> {
  organizationId: string;
  enabled: boolean;
  config: TConfig;
  hasSecret: boolean;
  configuredProviders: string[];
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export function normalizeGatewayConfig(
  value: unknown,
  providerRegistry: GatewayProviderManifestRegistry = defaultGatewayProviderManifestRegistry,
): GatewayIntegrationConfig {
  const config = isRecord(value) ? value : {};
  const providers = Array.isArray(config.providers) ? config.providers : [];
  const modelPolicies = normalizeGatewayModelPolicyRules(config.modelPolicies);
  const routingPolicy = normalizeGatewayRoutingPolicy(config.routingPolicy);
  const autoRouter = normalizeGatewayAutoRouterConfig(config.autoRouter);
  const plugins = normalizeGatewayPluginConfigs(config.plugins);
  return {
    observability: normalizeGatewayObservabilityConfig(config.observability),
    providers: providers
      .filter(isRecord)
      .map((provider) => {
        const rawProvider = stringValue(provider.provider, '').trim();
        const normalizedProvider = rawProvider ? providerRegistry.normalize(rawProvider) : '';
        const headers = stringRecord(provider.headers);
        const fallbackPolicy = normalizeGatewayFallbackPolicy(provider.fallbackPolicy);
        const retryPolicy = normalizeGatewayRetryPolicy(provider.retryPolicy);
        const circuitBreakerPolicy = normalizeGatewayCircuitBreakerPolicy(
          provider.circuitBreakerPolicy,
        );
        const loadBalance = normalizeGatewayLoadBalancePolicy(provider.loadBalance);
        const routingPolicy = normalizeGatewayRoutingPolicy(provider.routingPolicy);
        const timeoutMs = clampInteger(provider.timeoutMs, 1, 600_000);
        const baseUrl = normalizedProvider
          ? normalizeGatewayProviderBaseUrl(normalizedProvider, provider.baseUrl, providerRegistry)
          : undefined;
        return {
          provider: normalizedProvider,
          enabled: booleanValue(provider.enabled, true),
          ...(baseUrl ? { baseUrl } : {}),
          ...(timeoutMs !== null ? { timeoutMs } : {}),
          ...(headers ? { headers } : {}),
          ...(fallbackPolicy ? { fallbackPolicy } : {}),
          ...(retryPolicy ? { retryPolicy } : {}),
          ...(circuitBreakerPolicy ? { circuitBreakerPolicy } : {}),
          ...(loadBalance ? { loadBalance } : {}),
          ...(routingPolicy ? { routingPolicy } : {}),
        };
      })
      .filter((provider) => provider.provider.length > 0),
    ...(plugins.length > 0 ? { plugins } : {}),
    ...(routingPolicy ? { routingPolicy } : {}),
    ...(modelPolicies.length > 0 ? { modelPolicies } : {}),
    ...(autoRouter ? { autoRouter } : {}),
  };
}

function normalizeGatewayObservabilityConfig(value: unknown): GatewayObservabilityConfig {
  const record = isRecord(value) ? value : {};
  return {
    traceCapture: normalizeGatewayTraceCaptureConfig(record.traceCapture),
  };
}

export function normalizeGatewayTraceCaptureConfig(value: unknown): GatewayTraceCaptureConfig {
  const record = isRecord(value) ? value : {};
  const defaults = defaultGatewayTraceCaptureConfig();
  const mode: GatewayTraceCaptureMode =
    record.mode === 'off' || record.mode === 'all' || record.mode === 'filtered'
      ? record.mode
      : defaults.mode;
  const filters = Array.isArray(record.filters)
    ? record.filters.flatMap(normalizeGatewayTraceCaptureFilter)
    : [];
  return {
    mode,
    ...(mode === 'filtered'
      ? { filters: filters.length > 0 ? filters : [...DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS] }
      : {}),
  };
}

/**
 * Persisted observability filters are the generic check signals only.
 * Capability-owned evidence signals (for example policy decision actions and
 * reviewer spans) are owned by each capability's evidence policy and projected
 * onto the runtime capture config by the API resolver, so those filter shapes
 * are rejected here rather than stored under the observability slice.
 */
function normalizeGatewayTraceCaptureFilter(value: unknown): GatewayTraceCaptureFilter[] {
  if (!isRecord(value)) return [];
  if (value.type === 'recovered_request') {
    return [{ type: 'recovered_request' }];
  }
  if (value.type === 'duration_ms') {
    const threshold = clampNumber(value.value, 1, 86_400_000);
    return threshold === null ? [] : [{ type: 'duration_ms', op: 'gte', value: threshold }];
  }
  if (value.type === 'cost_usd') {
    const threshold = clampNumber(value.value, 0, 1_000_000);
    return threshold === null ? [] : [{ type: 'cost_usd', op: 'gte', value: threshold }];
  }
  if (value.type === 'tokens') {
    const threshold = clampInteger(value.value, 1, 1_000_000_000);
    return threshold === null ? [] : [{ type: 'tokens', op: 'gte', value: threshold }];
  }
  if (value.type === 'status_code') {
    const codes = Array.isArray(value.codes)
      ? value.codes
          .map(clampStatus)
          .filter((status): status is number => status !== null)
          .filter((status, index, all) => all.indexOf(status) === index)
      : [];
    const ranges = Array.isArray(value.ranges)
      ? value.ranges
          .filter(isRecord)
          .map((range) => ({
            from: clampStatus(range.from),
            to: clampStatus(range.to),
          }))
          .filter((range) => range.from !== null && range.to !== null && range.from <= range.to)
          .map((range) => ({ from: range.from!, to: range.to! }))
      : [];
    return codes.length > 0 || ranges.length > 0
      ? [
          {
            type: 'status_code',
            ...(codes.length > 0 ? { codes } : {}),
            ...(ranges.length > 0 ? { ranges } : {}),
          },
        ]
      : [];
  }
  if (value.type === 'provider_error_category') {
    const categories = stringArray(value.categories)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .filter((entry, index, all) => all.indexOf(entry) === index);
    return categories.length > 0 ? [{ type: 'provider_error_category', categories }] : [];
  }
  return [];
}

export type { GatewayPluginConfig } from './plugins.js';

export function normalizeGatewaySecret(value: unknown): GatewayIntegrationSecret {
  const rawProviders = isRecord(value) && isRecord(value.providers) ? value.providers : {};
  return {
    providers: Object.fromEntries(
      Object.entries(rawProviders).flatMap(([provider, raw]) => {
        if (!isRecord(raw)) return [];
        const apiKey = stringValue(raw.apiKey, '');
        if (!apiKey) return [];
        const secretKey = stringValue(raw.secretKey, '');
        const headers = stringRecord(raw.headers);
        const additionalApiKeys = stringArray(raw.additionalApiKeys).filter(
          (key) => key !== apiKey,
        );
        return [
          [
            provider.toLowerCase(),
            {
              apiKey,
              ...(secretKey ? { secretKey } : {}),
              ...(headers ? { headers } : {}),
              ...(additionalApiKeys.length > 0 ? { additionalApiKeys } : {}),
            },
          ],
        ];
      }),
    ),
  };
}

export function mergeGatewaySecrets(
  existing: GatewayIntegrationSecret,
  next: GatewayIntegrationSecret,
): GatewayIntegrationSecret {
  return {
    providers: {
      ...existing.providers,
      ...next.providers,
    },
  };
}

export function removeGatewaySecrets(
  existing: GatewayIntegrationSecret,
  providers: readonly string[],
): GatewayIntegrationSecret {
  const removed = new Set(providers.map((provider) => provider.toLowerCase()));
  return {
    providers: Object.fromEntries(
      Object.entries(existing.providers).filter(([provider]) => !removed.has(provider)),
    ),
  };
}

export function parseGatewaySecretText(value: string): GatewayIntegrationSecret {
  return normalizeGatewaySecret(safeJsonObject(value));
}

export function serializeGatewaySecret(value: GatewayIntegrationSecret): string {
  return JSON.stringify(normalizeGatewaySecret(value));
}

export function findGatewayProviderConfig(
  config: GatewayIntegrationConfig,
  provider: string,
): GatewayProviderConfig | null {
  const normalized = provider.toLowerCase();
  return config.providers.find((entry) => entry.provider.toLowerCase() === normalized) ?? null;
}

export function findGatewayProviderSecret(
  secret: GatewayIntegrationSecret,
  provider: string,
): GatewayProviderSecret | null {
  return secret.providers[provider.toLowerCase()] ?? null;
}

function normalizeGatewayFallbackPolicy(value: unknown): GatewayFallbackPolicy | null {
  if (!isRecord(value)) return null;
  const ranges = Array.isArray(value.statusRanges)
    ? value.statusRanges
        .filter(isRecord)
        .map((range) => ({
          from: clampStatus(range.from),
          to: clampStatus(range.to),
        }))
        .filter((range) => range.from !== null && range.to !== null && range.from <= range.to)
        .map((range) => ({ from: range.from!, to: range.to! }))
    : [];
  const codes = Array.isArray(value.statusCodes)
    ? value.statusCodes
        .map(clampStatus)
        .filter((status): status is number => status !== null)
        .filter((status, index, all) => all.indexOf(status) === index)
    : [];

  return {
    enabled: booleanValue(value.enabled, true),
    ...(codes.length > 0 ? { statusCodes: codes } : {}),
    ...(ranges.length > 0 ? { statusRanges: ranges } : {}),
    networkErrors: booleanValue(value.networkErrors, true),
  };
}

function normalizeGatewayRetryPolicy(value: unknown): GatewayRetryPolicy | null {
  if (!isRecord(value)) return null;
  const ranges = Array.isArray(value.statusRanges)
    ? value.statusRanges
        .filter(isRecord)
        .map((range) => ({
          from: clampStatus(range.from),
          to: clampStatus(range.to),
        }))
        .filter((range) => range.from !== null && range.to !== null && range.from <= range.to)
        .map((range) => ({ from: range.from!, to: range.to! }))
    : [];
  const codes = Array.isArray(value.statusCodes)
    ? value.statusCodes
        .map(clampStatus)
        .filter((status): status is number => status !== null)
        .filter((status, index, all) => all.indexOf(status) === index)
    : [];

  return {
    enabled: booleanValue(value.enabled, true),
    maxRetries: clampInteger(value.maxRetries, 0, 10) ?? 0,
    ...(codes.length > 0 ? { statusCodes: codes } : {}),
    ...(ranges.length > 0 ? { statusRanges: ranges } : {}),
    networkErrors: booleanValue(value.networkErrors, false),
    followRetryAfter: booleanValue(value.followRetryAfter, true),
    maxRetryAfterMs: clampInteger(value.maxRetryAfterMs, 0, 60_000) ?? 60_000,
    baseDelayMs: clampInteger(value.baseDelayMs, 0, 30_000) ?? 250,
    maxDelayMs: clampInteger(value.maxDelayMs, 0, 60_000) ?? 2_000,
  };
}

function normalizeGatewayCircuitBreakerPolicy(value: unknown): GatewayCircuitBreakerPolicy | null {
  if (!isRecord(value)) return null;
  const ranges = Array.isArray(value.statusRanges)
    ? value.statusRanges
        .filter(isRecord)
        .map((range) => ({
          from: clampStatus(range.from),
          to: clampStatus(range.to),
        }))
        .filter((range) => range.from !== null && range.to !== null && range.from <= range.to)
        .map((range) => ({ from: range.from!, to: range.to! }))
    : [];
  const codes = Array.isArray(value.statusCodes)
    ? value.statusCodes
        .map(clampStatus)
        .filter((status): status is number => status !== null)
        .filter((status, index, all) => all.indexOf(status) === index)
    : [];

  return {
    enabled: booleanValue(value.enabled, true),
    failureThreshold: clampInteger(value.failureThreshold, 1, 100) ?? 5,
    ...(codes.length > 0 ? { statusCodes: codes } : {}),
    ...(ranges.length > 0 ? { statusRanges: ranges } : {}),
    networkErrors: booleanValue(value.networkErrors, true),
    openStateDurationMs: clampInteger(value.openStateDurationMs, 1_000, 3_600_000) ?? 30_000,
  };
}

function normalizeGatewayLoadBalancePolicy(value: unknown): GatewayLoadBalancePolicy | null {
  if (!isRecord(value)) return null;
  const strategy: GatewayLoadBalanceStrategy =
    value.strategy === 'random' ? 'random' : 'round-robin';
  return {
    enabled: booleanValue(value.enabled, true),
    strategy,
  };
}

function normalizeGatewayRoutingPolicy(value: unknown): GatewayRoutingPolicy | null {
  if (!isRecord(value)) return null;
  const health = normalizeHealthFilter(recordField(value.filters)?.health);
  const scorerRecord = recordField(value.scorer);
  const strategy = normalizeRoutingScorerStrategy(scorerRecord?.strategy);
  const weights = normalizeRoutingWeights(scorerRecord?.weights);
  const tieBreaker: GatewayLoadBalanceStrategy =
    value.tieBreaker === 'random' ? 'random' : 'round-robin';

  const filters = {
    ...(health ? { health } : {}),
  };
  const scorer = {
    ...(strategy ? { strategy } : {}),
    ...(weights ? { weights } : {}),
  };

  const normalized: GatewayRoutingPolicy = {
    ...(Object.keys(filters).length > 0 ? { filters } : {}),
    ...(Object.keys(scorer).length > 0 ? { scorer } : {}),
    tieBreaker,
  };
  return Object.keys(normalized).length > 1 || normalized.tieBreaker !== 'round-robin'
    ? normalized
    : null;
}

function normalizeGatewayAutoRouterConfig(value: unknown): GatewayAutoRouterConfig | null {
  if (!isRecord(value)) return null;
  const allowedModels = stringArray(value.allowedModels).map((entry) => entry.toLowerCase());
  const qualityCostTradeoff = clampInteger(value.qualityCostTradeoff, 0, 10);
  return {
    enabled: booleanValue(value.enabled, true),
    ...(allowedModels.length > 0 ? { allowedModels } : {}),
    ...(qualityCostTradeoff !== null ? { qualityCostTradeoff } : {}),
  };
}

function normalizeHealthFilter(value: unknown): GatewayRoutingHealthFilter | null {
  if (!isRecord(value)) return null;
  return { excludeUnavailable: booleanValue(value.excludeUnavailable, true) };
}

function normalizeRoutingScorerStrategy(value: unknown): GatewayRoutingScorerStrategy | null {
  return value === 'least-busy' ||
    value === 'lowest-latency' ||
    value === 'cost-aware' ||
    value === 'budget-aware' ||
    value === 'health-aware' ||
    value === 'balanced'
    ? value
    : null;
}

function normalizeRoutingWeights(
  value: unknown,
): Partial<Record<GatewayRoutingScoreKey, number>> | null {
  if (!isRecord(value)) return null;
  const entries = (
    [
      'priority',
      'cost',
      'latency',
      'load',
      'budgetHeadroom',
      'health',
    ] satisfies GatewayRoutingScoreKey[]
  ).flatMap((key) => {
    const number = finiteNumber(value[key]);
    return number === null ? [] : [[key, number] as const];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

function safeJsonObject(value: string): Record<string, unknown> {
  return parseJsonRecord(value) ?? {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordField(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function clampStatus(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  return value >= 100 && value <= 599 ? value : null;
}

function clampInteger(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

function clampNumber(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringRecord(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}
