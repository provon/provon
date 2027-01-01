import type { RequestContext } from '@provon/auth/request-context';
import type { GatewayBodyMetadata } from '../request/metadata.js';
import type { GatewayRequestCapabilityRequirements } from '../providers/capabilities.js';
import type {
  GatewayProviderCredentialSnapshot,
  GatewayProviderKeySnapshot,
  GatewayProviderKeyRuntimeTargetProjection,
  GatewayProviderModelBindingSnapshot,
} from '../providers/keys.js';
import type {
  GatewayProvider,
  GatewayProviderAuthScheme,
  GatewayProviderEndpointConfig,
  GatewayUpstreamAuthType,
} from '../providers/types.js';
import type { GatewayCircuitBreakerPolicy } from '../attempt/circuit-breaker.js';
import type { GatewayFallbackPolicy } from '../attempt/fallback-policy.js';
import type { GatewayRetryPolicy } from '../attempt/retry-policy.js';
import type { GatewayIntegrationConfig, GatewayPluginConfig } from '../settings/schema.js';
import type { GatewayObservabilitySettings } from '../telemetry/types.js';
import type { GatewayUsagePolicy } from '../usage/limits.js';
import type {
  GatewayTargetAvailability,
  GatewayTargetHealthStatus,
  GatewayTargetStateSnapshot,
} from './target-state.js';

/**
 * Routing contracts: the resolved upstream a planner hands to attempt
 * execution, and the runtime snapshot a resolve pass runs against.
 */

export interface GatewayUpstream {
  provider: GatewayProvider | string;
  /** Static, code-owned protocol driver used to prepare this upstream request. */
  driverId?: string;
  apiKey: string;
  authType: GatewayUpstreamAuthType;
  baseUrl?: string;
  endpointConfig?: GatewayProviderEndpointConfig;
  authScheme?: GatewayProviderAuthScheme;
  /** Model id expected by this resolved upstream. */
  upstreamModelId?: string;
  headers?: Record<string, string>;
  /**
   * Bounds the wait for response headers. It deliberately does not bound the
   * response body: a slow completion is not a stalled one, and cutting one off
   * truncates a correct response mid-token. The body is bounded by the executor's
   * stream idle timeout instead.
   */
  timeoutMs?: number;
  fallbackPolicy?: GatewayFallbackPolicy;
  retryPolicy?: GatewayRetryPolicy;
  circuitBreakerPolicy?: GatewayCircuitBreakerPolicy;
  /**
   * Distinguishes equivalent upstreams that share provider/baseUrl/model but use
   * different credentials (e.g. multi-key load balancing) so circuit breaker
   * state is tracked per credential. Omit for single-credential upstreams.
   */
  targetId?: string;
  /** Snapshot of the configured Provider Key selected for this upstream. */
  target?: GatewayProviderKeySnapshot;
  /** Snapshot of the credential selected under the Provider Key. */
  credential?: GatewayProviderCredentialSnapshot;
  /** Provider Key model mapping selected for this request, when configured. */
  modelBinding?: GatewayProviderModelBindingSnapshot;
  /** Runtime signals used by routing planners. These are not configuration facts. */
  routingSignals?: GatewayUpstreamRoutingSignals;
  /**
   * Additional ordering value used within a provider. Lower values are tried
   * first. Provider routing still decides the provider-level order.
   */
  routingPriority?: number;
}

export interface GatewayUpstreamRoutingSignals {
  availability?: GatewayTargetAvailability;
  healthStatus?: GatewayTargetHealthStatus;
  inFlight?: number;
  latencyEwmaMs?: number | null;
  successEwma?: number | null;
  budgetHeadroom?: number | null;
  runtimeState?: GatewayTargetStateSnapshot | null;
}

export type GatewayUpstreamResolverResult = GatewayUpstream | GatewayUpstream[] | null | undefined;

export interface GatewayRuntimeHints {
  budgetHeadroom?: number | null;
}

/**
 * Auto Router is invoked explicitly with `model: "auto"`. This is the
 * aggregation surface: scoring strategy and load-balance vocabulary live with
 * the planner and load balancer respectively.
 */
export interface GatewayAutoRouterConfig {
  /** Auto Router is on unless a project explicitly sets this to `false`. */
  enabled: boolean;
  allowedModels?: string[];
  /**
   * 0 favors higher quality signals; 10 favors lower estimated cost.
   */
  qualityCostTradeoff?: number;
}

/** Organization-scoped runtime configuration snapshot (models, providers, rules). */
export interface GatewayProjectRuntimeSnapshot {
  organizationId: string;
  enabled: boolean;
  config: GatewayIntegrationConfig;
  observability: GatewayObservabilitySettings;
  plugins: readonly GatewayPluginConfig[];
  targets: readonly GatewayProviderKeyRuntimeTargetProjection[];
  usagePolicies: readonly GatewayUsagePolicy[];
  updatedAt: number | null;
}

export interface GatewayResolveInput {
  requestContext: RequestContext;
  provider: string;
  authType?: GatewayUpstreamAuthType;
  targetId?: string;
  path: string;
  request: Request;
  /**
   * The request body as received. Resolvers must not assume the model field names
   * the upstream they are resolving for; `requirements.model` carries that.
   */
  requestBodyText: string;
  requestBody?: Record<string, unknown> | null;
  /** Parsed body facts, so resolvers need not re-parse the body themselves. */
  requestMetadata?: GatewayBodyMetadata;
  requirements?: GatewayRequestCapabilityRequirements;
  runtimeSnapshot?: GatewayProjectRuntimeSnapshot;
  runtimeHints?: GatewayRuntimeHints;
}

export type GatewayUpstreamResolver = (
  input: GatewayResolveInput,
) => Promise<GatewayUpstreamResolverResult> | GatewayUpstreamResolverResult;

/** Minimal caller scope a runtime snapshot needs: the owning organization and an optional project target. */
export interface GatewayRuntimeScope {
  organizationId: string;
  projectId?: string;
}

export interface GatewayProjectRuntimeResolveInput {
  requestContext: GatewayRuntimeScope;
  path: string;
  request: Request;
  runBackgroundTask?: (task: Promise<void>) => void;
}

export type GatewayProjectRuntimeResolver = (
  input: GatewayProjectRuntimeResolveInput,
) =>
  | Promise<GatewayProjectRuntimeSnapshot | null | undefined>
  | GatewayProjectRuntimeSnapshot
  | null
  | undefined;
