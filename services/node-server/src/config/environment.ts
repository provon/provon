import {
  type DataRetentionOptions,
  loadDataRetentionOptions,
} from '@provon/observability/data-retention';
import { optionalString, positiveInteger } from '@provon/observability/env-integer';
import {
  loadOtlpOptions,
  type OtlpRuntimeOptions,
} from '@provon/api/observability/runtime-options';
import { parseNonNegativeInteger, parsePositiveInteger } from './env-integers.js';
import {
  DEFAULT_TELEMETRY_LOGS_TABLE,
  DEFAULT_TELEMETRY_METRICS_TABLE,
  DEFAULT_TELEMETRY_SPANS_TABLE,
  type TelemetryDbConfig,
  type TelemetryTenantIsolationConfig,
  type TelemetryTenantIsolationMode,
} from '@provon/telemetry-store/config';
import {
  loadManagedProvider,
  type ManagedProviderSettings,
} from '@provon/api/gateway/runtime/managed-provider';

const DEFAULT_DATA_DIR = '.provon/data';
const DEFAULT_META_DB_URL = `libsql:${DEFAULT_DATA_DIR}/meta.db`;
const DEFAULT_METERING_DB_URL = `libsql:${DEFAULT_DATA_DIR}/metering.db`;
const DEFAULT_JOBS_DB_URL = `libsql:${DEFAULT_DATA_DIR}/jobs.db`;
const DEFAULT_GATEWAY_DB_URL = `libsql:${DEFAULT_DATA_DIR}/gateway.db`;
const DEFAULT_TELEMETRY_DB_URL = `duckdb:${DEFAULT_DATA_DIR}/telemetry.duckdb`;
const DEFAULT_BLOB_DIR = '.provon/blobs';
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3000;
const DEFAULT_VERSION = '0.0.1';
const DEFAULT_BACKGROUND_META_STORE_MAINTENANCE_INTERVAL_MS = 6 * 60 * 60_000;
const DEFAULT_BACKGROUND_META_STORE_MAINTENANCE_BATCH_SIZE = 1_000;
const DEFAULT_BACKGROUND_TRACE_SUMMARY_MATERIALIZATION_INTERVAL_MS = 5_000;
const DEFAULT_BACKGROUND_TRACE_SUMMARY_MATERIALIZATION_BATCH_SIZE = 1_000;
const DEFAULT_BACKGROUND_TRACE_SUMMARY_MATERIALIZATION_LOCK_MS = 60_000;
const DEFAULT_BACKGROUND_FINDING_WORK_ITEM_SYNC_INTERVAL_MS = 300_000;
const DEFAULT_BACKGROUND_DIAGNOSTICS_INTERVAL_MS = 1_000;
const DEFAULT_BACKGROUND_DIAGNOSTICS_BATCH_SIZE = 100;
const DEFAULT_BACKGROUND_DIAGNOSTICS_LOCK_MS = 5 * 60 * 1_000;
const DEFAULT_BACKGROUND_GATEWAY_STALE_RESERVATION_INTERVAL_MS = 60_000;
const DEFAULT_BACKGROUND_GATEWAY_STALE_RESERVATION_MS = 10 * 60_000;
const DEFAULT_BACKGROUND_GATEWAY_STALE_RESERVATION_BATCH_SIZE = 100;
const DEFAULT_BACKGROUND_WEBHOOK_DELIVERY_INTERVAL_MS = 5_000;
const DEFAULT_BACKGROUND_WEBHOOK_DELIVERY_BATCH_SIZE = 50;
/** New incremental facts are accepted for 90 days after their original occurrence. */
const DEFAULT_USAGE_REPLAY_WINDOW_MS = 90 * 24 * 60 * 60_000;
const DEFAULT_PSEUDONYMIZATION_KEY_ID = '1';
const PSEUDONYMIZATION_KEY_ID_PATTERN = /^[a-z0-9]{1,8}$/;

export interface MeteringConfig {
  /** Incremental admission window, capped at the fixed 90-day receipt horizon. */
  readonly usageReplayWindowMs: number;
  readonly maintenanceIntervalMs: number;
}

export interface BackgroundRuntimeConfig {
  readonly metaStoreMaintenance: {
    readonly intervalMs: number;
    readonly batchSize: number;
  };
  readonly traceSummaryMaterialization: {
    readonly intervalMs: number;
    readonly batchSize: number;
    readonly lockMs: number;
  };
  readonly findingWorkItemSync: {
    readonly intervalMs: number;
  };
  readonly webhookDelivery: {
    readonly intervalMs: number;
    readonly batchSize: number;
  };
  readonly diagnostics: {
    readonly intervalMs: number;
    readonly batchSize: number;
    readonly lockMs: number;
  };
  readonly gatewayUsageStaleReservation: GatewayStaleReservationConfig;
}

export interface GatewayStaleReservationConfig {
  readonly enabled: boolean;
  readonly intervalMs: number;
  readonly olderThanMs: number;
  readonly limit: number;
}

export interface ServerConfig {
  readonly version: string;
  readonly metaDb: {
    readonly url: string;
    readonly authToken?: string;
  };
  readonly meteringDb: {
    readonly url: string;
    readonly authToken?: string;
  };
  /**
   * Background job queues. The only Provon database that holds no records —
   * losing it drops queued work and nothing else.
   */
  readonly jobsDb: {
    readonly url: string;
    readonly authToken?: string;
  };
  /**
   * Gateway runtime state: rate-limit windows and in-flight reservations,
   * written on the request path and therefore kept off the metadata writer.
   */
  readonly gatewayDb: {
    readonly url: string;
    readonly authToken?: string;
  };
  readonly telemetryBackend: TelemetryDbConfig;
  /**
   * Concurrent DuckDB read connections per telemetry database. Defaults to the
   * machine's parallelism, capped. Under organization isolation this applies
   * per tenant, so lower it when one process serves many organizations.
   */
  readonly telemetryReadConnections?: number;
  readonly http: {
    readonly host: string;
    readonly port: number;
  };
  readonly otlp: OtlpRuntimeOptions;
  readonly blobStorage: {
    readonly filesystemPath: string;
  };
  readonly dataRetention: DataRetentionOptions;
  readonly background: BackgroundRuntimeConfig;
  readonly metering: MeteringConfig;
  /** Managed provider project; absent means no managed models are served. */
  readonly managedProvider?: ManagedProviderSettings;
  /**
   * Versioned HMAC key for guardrail `redactionMode: 'pseudonymization'`.
   * Absent unless `PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY` is set; exchanges
   * selecting pseudonymization then fail closed at request time.
   */
  readonly guardrailPseudonymizationKey?: {
    readonly id: string;
    readonly secret: string;
  };
}

export function loadServerConfig(env: Record<string, unknown>): ServerConfig {
  const issues: string[] = [];
  const metaDbAuthToken = optionalString(env, 'PROVON_META_DB_AUTH_TOKEN');
  const meteringDbAuthToken = optionalString(env, 'PROVON_METERING_DB_AUTH_TOKEN');
  const jobsDbAuthToken = optionalString(env, 'PROVON_JOBS_DB_AUTH_TOKEN');
  const gatewayDbAuthToken = optionalString(env, 'PROVON_GATEWAY_DB_AUTH_TOKEN');
  const metaDbUrl = normalizeLibsqlUrl(
    optionalString(env, 'PROVON_META_DB_URL') ?? DEFAULT_META_DB_URL,
  );
  const meteringDbUrl = normalizeLibsqlUrl(
    optionalString(env, 'PROVON_METERING_DB_URL') ?? DEFAULT_METERING_DB_URL,
  );
  const jobsDbUrl = normalizeLibsqlUrl(
    optionalString(env, 'PROVON_JOBS_DB_URL') ?? DEFAULT_JOBS_DB_URL,
  );
  const gatewayDbUrl = normalizeLibsqlUrl(
    optionalString(env, 'PROVON_GATEWAY_DB_URL') ?? DEFAULT_GATEWAY_DB_URL,
  );
  // Sharing one file would put these back on a single SQLite writer, which is
  // exactly the contention each database exists to avoid.
  issues.push(
    ...duplicateDatabaseUrlIssues({
      PROVON_META_DB_URL: metaDbUrl,
      PROVON_METERING_DB_URL: meteringDbUrl,
      PROVON_JOBS_DB_URL: jobsDbUrl,
      PROVON_GATEWAY_DB_URL: gatewayDbUrl,
    }),
  );
  const telemetryBackend = loadTelemetryDbConfig(
    {
      ...env,
      PROVON_TELEMETRY_DB_URL:
        optionalString(env, 'PROVON_TELEMETRY_DB_URL') ?? DEFAULT_TELEMETRY_DB_URL,
    },
    issues,
  );
  const managedProviderSettings = loadManagedProvider(env as Record<string, string | undefined>);
  const guardrailPseudonymizationKey = loadGuardrailPseudonymizationKey(env, issues);
  const config: ServerConfig = {
    version: optionalString(env, 'PROVON_VERSION') ?? DEFAULT_VERSION,
    metaDb: {
      url: metaDbUrl,
      ...(metaDbAuthToken ? { authToken: metaDbAuthToken } : {}),
    },
    meteringDb: {
      url: meteringDbUrl,
      ...(meteringDbAuthToken ? { authToken: meteringDbAuthToken } : {}),
    },
    jobsDb: {
      url: jobsDbUrl,
      ...(jobsDbAuthToken ? { authToken: jobsDbAuthToken } : {}),
    },
    gatewayDb: {
      url: gatewayDbUrl,
      ...(gatewayDbAuthToken ? { authToken: gatewayDbAuthToken } : {}),
    },
    telemetryBackend,
    ...(optionalString(env, 'PROVON_TELEMETRY_READ_CONNECTIONS')
      ? {
          telemetryReadConnections: positiveInteger(
            env,
            'PROVON_TELEMETRY_READ_CONNECTIONS',
            1,
            issues,
          ),
        }
      : {}),
    http: {
      host: optionalString(env, 'PROVON_HTTP_HOST') ?? DEFAULT_HOST,
      port: positiveInteger(env, 'PROVON_HTTP_PORT', DEFAULT_PORT, issues),
    },
    otlp: loadOtlpOptions(env, issues),
    blobStorage: {
      filesystemPath: optionalString(env, 'PROVON_BLOBS_DIR') ?? DEFAULT_BLOB_DIR,
    },
    dataRetention: loadDataRetentionOptions(env, issues),
    background: loadBackgroundRuntimeConfig(env),
    metering: loadMeteringConfig(env),
    ...(managedProviderSettings ? { managedProvider: managedProviderSettings } : {}),
    ...(guardrailPseudonymizationKey ? { guardrailPseudonymizationKey } : {}),
  };
  if (issues.length > 0) throw new ServerConfigError(issues);
  return config;
}

function loadGuardrailPseudonymizationKey(
  source: Record<string, unknown>,
  issues: string[],
): { id: string; secret: string } | undefined {
  const secret = optionalString(source, 'PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY');
  if (!secret) return undefined;
  const id =
    optionalString(source, 'PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY_ID') ??
    DEFAULT_PSEUDONYMIZATION_KEY_ID;
  if (!PSEUDONYMIZATION_KEY_ID_PATTERN.test(id)) {
    issues.push(
      `PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY_ID must match ${PSEUDONYMIZATION_KEY_ID_PATTERN.source} (lowercase alphanumeric, 1-8 chars)`,
    );
    return undefined;
  }
  return { id, secret };
}

function loadBackgroundRuntimeConfig(source: Record<string, unknown>): BackgroundRuntimeConfig {
  return {
    metaStoreMaintenance: {
      intervalMs: parseNonNegativeInteger(
        optionalString(source, 'PROVON_META_STORE_MAINTENANCE_INTERVAL_MS'),
        DEFAULT_BACKGROUND_META_STORE_MAINTENANCE_INTERVAL_MS,
      ),
      batchSize: DEFAULT_BACKGROUND_META_STORE_MAINTENANCE_BATCH_SIZE,
    },
    traceSummaryMaterialization: {
      intervalMs: parseNonNegativeInteger(
        optionalString(source, 'PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_INTERVAL_MS'),
        DEFAULT_BACKGROUND_TRACE_SUMMARY_MATERIALIZATION_INTERVAL_MS,
      ),
      batchSize: parsePositiveInteger(
        optionalString(source, 'PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_BATCH_SIZE'),
        DEFAULT_BACKGROUND_TRACE_SUMMARY_MATERIALIZATION_BATCH_SIZE,
      ),
      lockMs: parsePositiveInteger(
        optionalString(source, 'PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_LOCK_MS'),
        DEFAULT_BACKGROUND_TRACE_SUMMARY_MATERIALIZATION_LOCK_MS,
      ),
    },
    findingWorkItemSync: {
      intervalMs: parseNonNegativeInteger(
        optionalString(source, 'PROVON_FINDING_WORK_ITEM_SYNC_INTERVAL_MS'),
        DEFAULT_BACKGROUND_FINDING_WORK_ITEM_SYNC_INTERVAL_MS,
      ),
    },
    webhookDelivery: {
      intervalMs: parseNonNegativeInteger(
        optionalString(source, 'PROVON_WEBHOOK_DELIVERY_INTERVAL_MS'),
        DEFAULT_BACKGROUND_WEBHOOK_DELIVERY_INTERVAL_MS,
      ),
      batchSize: parsePositiveInteger(
        optionalString(source, 'PROVON_WEBHOOK_DELIVERY_BATCH_SIZE'),
        DEFAULT_BACKGROUND_WEBHOOK_DELIVERY_BATCH_SIZE,
      ),
    },
    diagnostics: {
      intervalMs: parseNonNegativeInteger(
        optionalString(source, 'PROVON_DIAGNOSTICS_INTERVAL_MS'),
        DEFAULT_BACKGROUND_DIAGNOSTICS_INTERVAL_MS,
      ),
      batchSize: parsePositiveInteger(
        optionalString(source, 'PROVON_DIAGNOSTICS_BATCH_SIZE'),
        DEFAULT_BACKGROUND_DIAGNOSTICS_BATCH_SIZE,
      ),
      lockMs: parsePositiveInteger(
        optionalString(source, 'PROVON_DIAGNOSTICS_LOCK_MS'),
        DEFAULT_BACKGROUND_DIAGNOSTICS_LOCK_MS,
      ),
    },
    gatewayUsageStaleReservation: {
      enabled: backgroundEnabled(rawString(source, 'PROVON_GATEWAY_USAGE_RECONCILIATION_ENABLED')),
      intervalMs: parseNonNegativeInteger(
        optionalString(source, 'PROVON_GATEWAY_USAGE_RECONCILIATION_INTERVAL_MS'),
        DEFAULT_BACKGROUND_GATEWAY_STALE_RESERVATION_INTERVAL_MS,
      ),
      olderThanMs: parsePositiveInteger(
        optionalString(source, 'PROVON_GATEWAY_USAGE_STALE_RESERVATION_MS'),
        DEFAULT_BACKGROUND_GATEWAY_STALE_RESERVATION_MS,
      ),
      limit: parsePositiveInteger(
        optionalString(source, 'PROVON_GATEWAY_USAGE_RECONCILIATION_BATCH_SIZE'),
        DEFAULT_BACKGROUND_GATEWAY_STALE_RESERVATION_BATCH_SIZE,
      ),
    },
  };
}

function backgroundEnabled(value: string | undefined): boolean {
  return value === undefined || !['0', 'false', 'off', 'no'].includes(value.toLowerCase());
}

function loadMeteringConfig(source: Record<string, unknown>): MeteringConfig {
  const usageReplayWindowMs = parsePositiveInteger(
    optionalString(source, 'PROVON_USAGE_REPLAY_WINDOW_MS'),
    DEFAULT_USAGE_REPLAY_WINDOW_MS,
  );
  if (usageReplayWindowMs > DEFAULT_USAGE_REPLAY_WINDOW_MS) {
    throw new Error('PROVON_USAGE_REPLAY_WINDOW_MS: cannot exceed 90 days');
  }
  return {
    usageReplayWindowMs,
    maintenanceIntervalMs: parsePositiveInteger(
      optionalString(source, 'PROVON_USAGE_MAINTENANCE_INTERVAL_MS'),
      60_000,
    ),
  };
}

function loadTelemetryDbConfig(
  source: Record<string, unknown>,
  issues: string[],
): TelemetryDbConfig {
  const url = optionalString(source, 'PROVON_TELEMETRY_DB_URL')!;
  const tenantIsolation = loadTelemetryTenantIsolationConfig(source, issues);
  const tables = {
    spansTable: DEFAULT_TELEMETRY_SPANS_TABLE,
    logsTable: DEFAULT_TELEMETRY_LOGS_TABLE,
    metricsTable: DEFAULT_TELEMETRY_METRICS_TABLE,
  };
  if (url.startsWith('duckdb:')) {
    const databasePath = url.slice('duckdb:'.length);
    if (!databasePath) issues.push('PROVON_TELEMETRY_DB_URL duckdb: URL requires a path');
    return {
      kind: 'duckdb',
      localPath: databasePath,
      ...(tenantIsolation ? { tenantIsolation } : {}),
      ...tables,
    };
  }
  issues.push('PROVON_TELEMETRY_DB_URL must start with duckdb:');
  return { kind: 'duckdb', localPath: '', ...tables };
}

function loadTelemetryTenantIsolationConfig(
  source: Record<string, unknown>,
  issues: string[],
): TelemetryTenantIsolationConfig | undefined {
  const mode = parseTelemetryTenantIsolationMode(
    optionalString(source, 'PROVON_TELEMETRY_TENANT_ISOLATION'),
    issues,
  );
  if (mode === 'shared') return undefined;
  return { mode };
}

function parseTelemetryTenantIsolationMode(
  value: string | undefined,
  issues: string[],
): TelemetryTenantIsolationMode {
  if (!value || value === 'organization' || value === 'org') return 'organization';
  if (value === 'shared') return 'shared';
  issues.push("PROVON_TELEMETRY_TENANT_ISOLATION must be 'shared' or 'organization'");
  return 'organization';
}

/**
 * Each libSQL database must live in its own file. Two names pointing at one
 * file silently reunites the writers these databases were split apart to keep
 * independent, so report every collision rather than just the first.
 */
function duplicateDatabaseUrlIssues(urlsByVariable: Record<string, string>): string[] {
  const variablesByUrl = new Map<string, string[]>();
  for (const [variable, url] of Object.entries(urlsByVariable)) {
    variablesByUrl.set(url, [...(variablesByUrl.get(url) ?? []), variable]);
  }
  return [...variablesByUrl.values()]
    .filter((variables) => variables.length > 1)
    .map((variables) => `${variables.join(', ')} must each use a different database`);
}

function normalizeLibsqlUrl(url: string): string {
  if (url.startsWith('libsql://')) return url;
  if (url.startsWith('libsql:')) return `file:${url.slice('libsql:'.length)}`;
  return url;
}

function rawString(source: Record<string, unknown>, name: string): string | undefined {
  const value = source[name];
  return typeof value === 'string' ? value : undefined;
}

class ServerConfigError extends Error {
  constructor(issues: string[]) {
    super(`Provon node-server configuration is invalid: ${issues.join('; ')}.`);
    this.name = 'ServerConfigError';
  }
}
