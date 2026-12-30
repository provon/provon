import type { GuardrailQueryService } from '@provon/observability/guardrails/query-service';
import { isTraceSummaryMaterializer } from '@provon/observability/trace-summary/materialization';
import type { DashboardQueryService } from '@provon/observability/dashboards/query-service';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';
import type { AnalysisRunHistory } from '@provon/observability/analysis/run-history';
import type { LogStore } from '@provon/observability/log-store';
import type { MetricStore } from '@provon/observability/metric-store';
import type { TelemetryDbConfig } from '@provon/telemetry-store/config';
import type { TelemetrySummaryQueryService } from '@provon/observability/trace-summary/query-service';
import type { TraceSummaryMaterializer } from '@provon/observability/trace-summary/materialization';
import type { TelemetryUsageQueryService } from '../usage/telemetry-usage.js';
import type { TraceStore } from '@provon/observability/trace/store';

export interface ObservabilityServices {
  traceStore: TraceStore;
  logStore: LogStore;
  metricStore: MetricStore;
  summaryQueryService: TelemetrySummaryQueryService & GuardrailQueryService;
  dashboardQueryService: DashboardQueryService;
  telemetryUsageQueryService: TelemetryUsageQueryService;
  conversationEvidenceQueryService: ConversationEvidenceQueryService;
  analysisRunHistory: AnalysisRunHistory;
}

export interface ManagedObservabilityServices extends ObservabilityServices {
  dispose?: () => void | Promise<void>;
}

export type ObservabilityServicesFactory = (
  duckdb: TelemetryDbConfig,
) => ManagedObservabilityServices;

export interface TenantTelemetryRouterOptions {
  readonly maxCachedOrganizations?: number;
  readonly idleTtlMs?: number;
  readonly now?: () => number;
  readonly onDisposeError?: (error: unknown, organizationId: string | undefined) => void;
}

const DEFAULT_MAX_CACHED_ORGANIZATIONS = 128;
const DEFAULT_IDLE_TTL_MS = 30 * 60 * 1000;

export interface ProjectOrganizationResolver {
  resolveOrganizationId(projectId: string): Promise<string>;
}

const cachedProjectOrganizationResolvers = new WeakSet<ProjectOrganizationResolver>();

/**
 * Memoizes project -> organization resolution.
 *
 * The mapping is immutable (projects never move between organizations), so a
 * resolved id is cached for the lifetime of the wrapper. Concurrent callers
 * share one in-flight lookup, and a rejected lookup is evicted so a transient
 * database failure does not poison the cache. Wrapping an already-cached
 * resolver returns it unchanged, letting every composition site wrap freely
 * while sharing one cache.
 */
export function cacheProjectOrganizationResolutions(
  resolver: ProjectOrganizationResolver,
): ProjectOrganizationResolver {
  if (cachedProjectOrganizationResolvers.has(resolver)) return resolver;
  const resolved = new Map<string, string>();
  const pending = new Map<string, Promise<string>>();
  const caching: ProjectOrganizationResolver = {
    resolveOrganizationId(projectId: string): Promise<string> {
      const hit = resolved.get(projectId);
      if (hit !== undefined) return Promise.resolve(hit);
      const inFlight = pending.get(projectId);
      if (inFlight) return inFlight;
      const lookup = resolver.resolveOrganizationId(projectId).then(
        (organizationId) => {
          resolved.set(projectId, organizationId);
          pending.delete(projectId);
          return organizationId;
        },
        (error) => {
          pending.delete(projectId);
          throw error;
        },
      );
      pending.set(projectId, lookup);
      return lookup;
    },
  };
  cachedProjectOrganizationResolvers.add(caching);
  return caching;
}

export function createTenantAwareObservabilityServices(
  baseConfig: TelemetryDbConfig,
  projectOrganizations: ProjectOrganizationResolver,
  factory: ObservabilityServicesFactory,
  options: TenantTelemetryRouterOptions = {},
): ObservabilityServices {
  if (baseConfig.tenantIsolation?.mode !== 'organization') {
    return factory(baseConfig);
  }

  const router = new TenantTelemetryRouter(baseConfig, projectOrganizations, factory, options);
  return {
    traceStore: {
      appendSpans: async (projectId, spans) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.appendSpans(projectId, spans),
        ),
      listTraceSpans: async (projectId, traceId) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.listTraceSpans(projectId, traceId),
        ),
      listTraceSpansForTraceIds: (projectId, traceIds, opts) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.listTraceSpansForTraceIds(projectId, traceIds, opts),
        ),
      listTaskRunSpans: (projectId, taskRunId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.listTaskRunSpans(projectId, taskRunId, opts),
        ),
      listTraceSpansByKeys: (projectId, keys, opts) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.listTraceSpansByKeys(projectId, keys, opts),
        ),
      listTraceSpansPage: (projectId, traceId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.listTraceSpansPage(projectId, traceId, opts),
        ),
      getTraceOverview: (projectId, traceId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.getTraceOverview(projectId, traceId, opts),
        ),
      getSpan: (projectId, traceId, spanId) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.getSpan(projectId, traceId, spanId),
        ),
      getConversationSpan: (projectId, conversationId, spanId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.getConversationSpan(projectId, conversationId, spanId, opts),
        ),
      listSpans: (projectId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.listSpans(projectId, opts),
        ),
      countSpans: (projectId) =>
        router.withContext(projectId, (observability) =>
          observability.traceStore.countSpans(projectId),
        ),
      clear: (projectId) =>
        router.withContext(projectId, (observability) => observability.traceStore.clear(projectId)),
      materializeSummariesForTraceIds: async (projectId, traceIds) => {
        await router.withContext(projectId, async (observability) => {
          const traceStore = observability.traceStore;
          if (!isTraceSummaryMaterializer(traceStore)) {
            throw new Error('tenant telemetry trace store cannot refresh trace summaries');
          }
          await traceStore.materializeSummariesForTraceIds(projectId, traceIds);
        });
      },
    } as TraceStore & TraceSummaryMaterializer,
    logStore: {
      appendLogs: (projectId, logs) =>
        router.withContext(projectId, (observability) =>
          observability.logStore.appendLogs(projectId, logs),
        ),
      listLogs: (projectId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.logStore.listLogs(projectId, opts),
        ),
      countLogs: (projectId) =>
        router.withContext(projectId, (observability) =>
          observability.logStore.countLogs(projectId),
        ),
      clearLogs: (projectId) =>
        router.withContext(projectId, (observability) =>
          observability.logStore.clearLogs(projectId),
        ),
    },
    metricStore: {
      appendMetrics: (projectId, metrics) =>
        router.withContext(projectId, (observability) =>
          observability.metricStore.appendMetrics(projectId, metrics),
        ),
      listMetrics: (projectId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.metricStore.listMetrics(projectId, opts),
        ),
      countMetrics: (projectId) =>
        router.withContext(projectId, (observability) =>
          observability.metricStore.countMetrics(projectId),
        ),
      clearMetrics: (projectId) =>
        router.withContext(projectId, (observability) =>
          observability.metricStore.clearMetrics(projectId),
        ),
    },
    summaryQueryService: {
      getGuardrailStats: (projectId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.summaryQueryService.getGuardrailStats(projectId, opts),
        ),
      listTraces: (projectId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.summaryQueryService.listTraces(projectId, opts),
        ),
      getTraceStats: (projectId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.summaryQueryService.getTraceStats(projectId, opts),
        ),
      listConversations: (projectId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.summaryQueryService.listConversations(projectId, opts),
        ),
      listUsers: (projectId, opts) =>
        router.withContext(projectId, (observability) =>
          observability.summaryQueryService.listUsers(projectId, opts),
        ),
    },
    dashboardQueryService: {
      executeWidgetsWithPriorRange: (projectId, widgets, startMs, endMs, options) =>
        router.withContext(projectId, (observability) =>
          observability.dashboardQueryService.executeWidgetsWithPriorRange(
            projectId,
            widgets,
            startMs,
            endMs,
            options,
          ),
        ),
    },
    telemetryUsageQueryService: {
      getTelemetryUsage: async (input) =>
        router.withOrganization(input.organizationId, (observability) =>
          observability.telemetryUsageQueryService.getTelemetryUsage(input),
        ),
    },
    conversationEvidenceQueryService: {
      conversationRefsForTraces: (projectId, traceIds) =>
        router.withContext(projectId, (observability) =>
          observability.conversationEvidenceQueryService.conversationRefsForTraces(
            projectId,
            traceIds,
          ),
        ),
      listConversationActivities: (projectId, window, options) =>
        router.withContext(projectId, (observability) =>
          observability.conversationEvidenceQueryService.listConversationActivities(
            projectId,
            window,
            options,
          ),
        ),
      conversationActivity: (projectId, conversationId) =>
        router.withContext(projectId, (observability) =>
          observability.conversationEvidenceQueryService.conversationActivity(
            projectId,
            conversationId,
          ),
        ),
      conversationTrajectoryEvidence: (projectId, window) =>
        router.withContext(projectId, (observability) =>
          observability.conversationEvidenceQueryService.conversationTrajectoryEvidence(
            projectId,
            window,
          ),
        ),
    },
    analysisRunHistory: {
      listAnalysisRuns: (projectId, options) =>
        router.withContext(projectId, (observability) =>
          observability.analysisRunHistory.listAnalysisRuns(projectId, options),
        ),
    },
  };
}

export async function resolveTenantTelemetryDbConfig(
  baseConfig: TelemetryDbConfig,
  organizationId: string,
): Promise<TelemetryDbConfig> {
  const isolation = baseConfig.tenantIsolation;
  if (!isolation || isolation.mode === 'shared') return baseConfig;

  const tenant = await tenantStorageId(organizationId);
  return {
    ...baseConfig,
    localPath: deriveTenantLocalPath(baseConfig.localPath, tenant),
  };
}

export async function provisionTenantTelemetryDbConfig(
  baseConfig: TelemetryDbConfig,
  organizationId: string,
): Promise<TelemetryDbConfig> {
  return resolveTenantTelemetryDbConfig(baseConfig, organizationId);
}

class TenantTelemetryRouter {
  private readonly servicesByOrganization = new Map<string, TenantTelemetryEntry>();
  private readonly maxCachedOrganizations: number;
  private readonly idleTtlMs: number;
  private readonly now: () => number;
  private readonly onDisposeError: (error: unknown, organizationId: string | undefined) => void;

  constructor(
    private readonly baseConfig: TelemetryDbConfig,
    private readonly projectOrganizations: ProjectOrganizationResolver,
    private readonly factory: ObservabilityServicesFactory,
    options: TenantTelemetryRouterOptions,
  ) {
    this.maxCachedOrganizations = nonNegativeInteger(
      options.maxCachedOrganizations,
      DEFAULT_MAX_CACHED_ORGANIZATIONS,
    );
    this.idleTtlMs = nonNegativeInteger(options.idleTtlMs, DEFAULT_IDLE_TTL_MS);
    this.now = options.now ?? (() => Date.now());
    this.onDisposeError = options.onDisposeError ?? (() => undefined);
  }

  async withContext<T>(
    projectId: string,
    operation: (observability: ManagedObservabilityServices) => Promise<T>,
  ): Promise<T> {
    const organizationId = await this.projectOrganizations.resolveOrganizationId(projectId);
    return this.withOrganizationServices(organizationId, operation);
  }

  withOrganization<T>(
    organizationId: string,
    operation: (observability: ManagedObservabilityServices) => Promise<T>,
  ): Promise<T> {
    return this.withOrganizationServices(organizationId, operation);
  }

  private withOrganizationServices<T>(
    organizationId: string,
    operation: (observability: ManagedObservabilityServices) => Promise<T>,
  ): Promise<T> {
    return this.withEntry(this.organizationEntry(organizationId), operation);
  }

  private async withEntry<T>(
    entry: TenantTelemetryEntry,
    operation: (observability: ManagedObservabilityServices) => Promise<T>,
  ): Promise<T> {
    const promise = entry.promise;
    if (!promise) throw new Error('tenant telemetry services were not initialized');
    entry.active += 1;
    entry.lastAccessAt = this.now();
    try {
      return await operation(await promise);
    } finally {
      entry.active -= 1;
      entry.lastAccessAt = this.now();
      this.evictIdleEntries(entry.lastAccessAt);
      this.evictOverflowEntries();
    }
  }

  private organizationEntry(organizationId: string): TenantTelemetryEntry {
    const now = this.now();
    this.evictIdleEntries(now);

    const existing = this.servicesByOrganization.get(organizationId);
    if (existing) {
      existing.lastAccessAt = now;
      return existing;
    }

    const entry = this.createEntry(organizationId, () => this.prepareTenantConfig(organizationId));
    this.servicesByOrganization.set(organizationId, entry);
    return entry;
  }

  private createEntry(
    organizationId: string,
    loadConfig: () => Promise<TelemetryDbConfig>,
  ): TenantTelemetryEntry {
    const entry: TenantTelemetryEntry = {
      organizationId,
      active: 0,
      lastAccessAt: this.now(),
    };
    entry.promise = Promise.resolve()
      .then(loadConfig)
      .then((tenantConfig) => this.factory(tenantConfig))
      .then((observability) => {
        entry.services = observability;
        return observability;
      })
      .catch((error) => {
        this.removeRejectedEntry(entry);
        throw error;
      });
    return entry;
  }

  private removeRejectedEntry(entry: TenantTelemetryEntry): void {
    if (this.servicesByOrganization.get(entry.organizationId) === entry) {
      this.servicesByOrganization.delete(entry.organizationId);
    }
  }

  private evictIdleEntries(now: number): void {
    if (this.idleTtlMs === Number.POSITIVE_INFINITY) return;
    const expiresBefore = now - this.idleTtlMs;
    for (const [organizationId, entry] of this.servicesByOrganization) {
      if (entry.active > 0 || !entry.services) continue;
      if (entry.lastAccessAt <= expiresBefore) {
        this.evictEntry(organizationId, entry);
      }
    }
  }

  private evictOverflowEntries(): void {
    if (this.servicesByOrganization.size <= this.maxCachedOrganizations) return;

    const candidates = [...this.servicesByOrganization.entries()]
      .filter(([, entry]) => entry.active === 0 && entry.services)
      .sort((left, right) => left[1].lastAccessAt - right[1].lastAccessAt);

    for (const [organizationId, entry] of candidates) {
      if (this.servicesByOrganization.size <= this.maxCachedOrganizations) return;
      this.evictEntry(organizationId, entry);
    }
  }

  private evictEntry(organizationId: string, entry: TenantTelemetryEntry): void {
    if (this.servicesByOrganization.get(organizationId) !== entry) return;
    this.servicesByOrganization.delete(organizationId);
    void this.disposeEntry(entry);
  }

  private async disposeEntry(entry: TenantTelemetryEntry): Promise<void> {
    try {
      await entry.services?.dispose?.();
    } catch (error) {
      this.onDisposeError(error, entry.organizationId);
    }
  }

  private async prepareTenantConfig(organizationId: string): Promise<TelemetryDbConfig> {
    return provisionTenantTelemetryDbConfig(this.baseConfig, organizationId);
  }
}

interface TenantTelemetryEntry {
  readonly organizationId: string;
  promise?: Promise<ManagedObservabilityServices>;
  services?: ManagedObservabilityServices;
  active: number;
  lastAccessAt: number;
}

function deriveTenantLocalPath(localPath: string, tenant: string): string {
  if (localPath === ':memory:') return `:memory:${tenant}`;
  const dot = localPath.lastIndexOf('.');
  if (dot <= 0 || (localPath.includes('/') && dot < localPath.lastIndexOf('/'))) {
    return `${localPath}_${tenant}`;
  }
  return `${localPath.slice(0, dot)}_${tenant}${localPath.slice(dot)}`;
}

function nonNegativeInteger(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

async function tenantStorageId(organizationId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(organizationId));
  return encodeBase32(new Uint8Array(digest));
}

function encodeBase32(input: Uint8Array): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let output = '';
  let buffer = 0;
  let bits = 0;

  for (const byte of input) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += alphabet[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += alphabet[(buffer << (5 - bits)) & 31];
  return output;
}
