import {
  type DataRetentionOptions,
  loadDataRetentionOptions,
} from '@provon/observability/data-retention';
import { optionalString } from '@provon/observability/env-integer';
import {
  loadOtlpOptions,
  type OtlpRuntimeOptions,
} from '@provon/api/observability/runtime-options';

const DEFAULT_VERSION = '0.0.1';
const DEFAULT_TELEMETRY_SPANS_TABLE = 'spans';
const DEFAULT_TELEMETRY_LOGS_TABLE = 'logs';
const DEFAULT_TELEMETRY_METRICS_TABLE = 'metrics';

export type WorkerTelemetryQuerySource = 'append-only-spans' | 'summaries';
export type WorkerTelemetryPayloadRetentionMode = 'all' | 'projected-only';

export interface BasinSqlTelemetryConfig {
  readonly kind: 'cloudflare-basin-sql';
  readonly accountId: string;
  readonly bucketName: string;
  readonly namespace: string;
  readonly apiToken: string;
  readonly apiBaseUrl?: string;
  readonly spansTable: string;
  readonly logsTable: string;
  readonly metricsTable: string;
}

interface WorkerConfigBase {
  readonly version: string;
  readonly otlp: OtlpRuntimeOptions;
  readonly dataRetention: DataRetentionOptions;
}

export interface WorkerAppConfig extends WorkerConfigBase {
  readonly telemetryBackend: BasinSqlTelemetryConfig;
}

export interface WorkerGatewayConfig extends WorkerConfigBase {
  readonly telemetryBackend?: never;
}

interface WorkerConfigBindings {
  readonly PROVON_META_DB: object;
  readonly PROVON_AUTH_SECRET: string;
  readonly PROVON_VERSION?: string;
  readonly PROVON_TELEMETRY_BACKEND?: string;
  readonly PROVON_TELEMETRY_QUERY_SOURCE?: string;
  readonly PROVON_TELEMETRY_PAYLOAD_RETENTION?: string;
  readonly PROVON_BASIN_SQL_ACCOUNT_ID?: string;
  readonly PROVON_BASIN_SQL_BUCKET?: string;
  readonly PROVON_BASIN_SQL_NAMESPACE?: string;
  readonly PROVON_BASIN_SQL_TOKEN?: string;
  readonly PROVON_BASIN_SQL_API_BASE_URL?: string;
  readonly PROVON_TELEMETRY_SUMMARY_QUEUE?: Pick<Queue<object>, 'send'>;
  readonly PROVON_OTLP_MAX_BYTES?: string;
  readonly PROVON_OTLP_MAX_BATCH_BYTES?: string;
  readonly PROVON_OTLP_MAX_JOB_BYTES?: string;
  readonly PROVON_OTLP_WORKER_BATCH_SIZE?: string;
  readonly PROVON_OTLP_WORKER_LOCK_MS?: string;
  readonly PROVON_OTLP_FLUSH_MAX_ROWS?: string;
  readonly PROVON_OTLP_FLUSH_MAX_BYTES?: string;
  readonly PROVON_OTLP_MAX_PENDING_JOBS?: string;
  readonly PROVON_DATA_RETENTION_BATCH_SIZE?: string;
  readonly PROVON_DATA_RETENTION_DELETE_TIMEOUT_MS?: string;
  readonly PROVON_DATA_RETENTION_MAX_RETRIES?: string;
  readonly PROVON_DATA_RETENTION_DELETE_MAX_FILES?: string;
}

interface LoadWorkerConfigFromBindingsOptions {
  requireTelemetrySummaryQueueForSummaryReads?: boolean;
}

interface LoadWorkerAppConfigOptions extends LoadWorkerConfigFromBindingsOptions {
  telemetryBackendRequired?: true;
}

interface LoadWorkerGatewayConfigOptions extends LoadWorkerConfigFromBindingsOptions {
  telemetryBackendRequired: false;
}

export const DEFAULT_WORKER_TELEMETRY_QUERY_SOURCE: WorkerTelemetryQuerySource = 'summaries';
const WORKER_TELEMETRY_QUERY_SOURCES = new Set<WorkerTelemetryQuerySource>([
  'append-only-spans',
  'summaries',
]);
const WORKER_TELEMETRY_PAYLOAD_RETENTION_MODES = new Set<WorkerTelemetryPayloadRetentionMode>([
  'all',
  'projected-only',
]);

export function loadWorkerConfigFromBindings(
  bindings: WorkerConfigBindings,
  options: LoadWorkerGatewayConfigOptions,
): WorkerGatewayConfig;
export function loadWorkerConfigFromBindings(
  bindings: WorkerConfigBindings,
  options?: LoadWorkerAppConfigOptions,
): WorkerAppConfig;
export function loadWorkerConfigFromBindings(
  bindings: WorkerConfigBindings,
  options: LoadWorkerAppConfigOptions | LoadWorkerGatewayConfigOptions = {},
): WorkerAppConfig | WorkerGatewayConfig {
  const source = bindings;
  const issues: string[] = [];
  const telemetryBackendRequired = options.telemetryBackendRequired ?? true;
  if (!bindings.PROVON_META_DB) issues.push('Missing required config: PROVON_META_DB');
  if (!bindings.PROVON_AUTH_SECRET) issues.push('Missing required config: PROVON_AUTH_SECRET');
  validateWorkerTelemetryQuerySourceConfig(bindings, issues, {
    requireTelemetrySummaryQueueForSummaryReads:
      options.requireTelemetrySummaryQueueForSummaryReads ?? false,
  });
  const requestedBackend = optionalString(source, 'PROVON_TELEMETRY_BACKEND');
  if (!requestedBackend && telemetryBackendRequired) {
    issues.push('Missing required config: PROVON_TELEMETRY_BACKEND');
  } else if (requestedBackend && requestedBackend !== 'cloudflare-basin-sql') {
    issues.push("PROVON_TELEMETRY_BACKEND must be 'cloudflare-basin-sql' for Worker deployments");
  }
  const telemetryBackend =
    requestedBackend === 'cloudflare-basin-sql'
      ? loadCloudflareBasinSqlTelemetryConfig(source, issues, telemetryBackendRequired)
      : undefined;
  const config: WorkerConfigBase = {
    version: optionalString(source, 'PROVON_VERSION') ?? DEFAULT_VERSION,
    // Workers receive no interval/cleanup bindings; schedule fields are pinned
    // to their internal defaults by the shared loader.
    otlp: loadOtlpOptions(source, issues, { schedule: 'default' }),
    dataRetention: loadDataRetentionOptions(source, issues, { interval: 'default' }),
  };
  if (issues.length > 0 || (telemetryBackendRequired && !telemetryBackend)) {
    throw new WorkerConfigError(issues);
  }
  return telemetryBackend ? { ...config, telemetryBackend } : config;
}

function loadCloudflareBasinSqlTelemetryConfig(
  source: WorkerConfigBindings,
  issues: string[],
  required: boolean,
): BasinSqlTelemetryConfig | undefined {
  const accountId = optionalString(source, 'PROVON_BASIN_SQL_ACCOUNT_ID');
  const bucketName = optionalString(source, 'PROVON_BASIN_SQL_BUCKET');
  const apiToken = optionalString(source, 'PROVON_BASIN_SQL_TOKEN');
  if (!accountId && required) issues.push('Missing required config: PROVON_BASIN_SQL_ACCOUNT_ID');
  if (!bucketName && required) issues.push('Missing required config: PROVON_BASIN_SQL_BUCKET');
  if (!apiToken && required) issues.push('Missing required config: PROVON_BASIN_SQL_TOKEN');
  if (!accountId || !bucketName || !apiToken) return undefined;
  return {
    kind: 'cloudflare-basin-sql',
    accountId,
    bucketName,
    namespace: optionalString(source, 'PROVON_BASIN_SQL_NAMESPACE') ?? 'default',
    apiToken,
    ...(optionalString(source, 'PROVON_BASIN_SQL_API_BASE_URL')
      ? { apiBaseUrl: optionalString(source, 'PROVON_BASIN_SQL_API_BASE_URL') }
      : {}),
    spansTable: DEFAULT_TELEMETRY_SPANS_TABLE,
    logsTable: DEFAULT_TELEMETRY_LOGS_TABLE,
    metricsTable: DEFAULT_TELEMETRY_METRICS_TABLE,
  };
}

function validateWorkerTelemetryQuerySourceConfig(
  bindings: WorkerConfigBindings,
  issues: string[],
  options: { requireTelemetrySummaryQueueForSummaryReads: boolean },
): void {
  const querySource = optionalString(bindings, 'PROVON_TELEMETRY_QUERY_SOURCE');
  if (
    querySource &&
    !WORKER_TELEMETRY_QUERY_SOURCES.has(querySource as WorkerTelemetryQuerySource)
  ) {
    issues.push(
      'Invalid PROVON_TELEMETRY_QUERY_SOURCE: expected "append-only-spans" or "summaries"',
    );
  }
  const payloadRetention = optionalString(bindings, 'PROVON_TELEMETRY_PAYLOAD_RETENTION');
  if (
    payloadRetention &&
    !WORKER_TELEMETRY_PAYLOAD_RETENTION_MODES.has(
      payloadRetention as WorkerTelemetryPayloadRetentionMode,
    )
  ) {
    issues.push('Invalid PROVON_TELEMETRY_PAYLOAD_RETENTION: expected "all" or "projected-only"');
  }
  if (
    options.requireTelemetrySummaryQueueForSummaryReads &&
    (querySource ?? DEFAULT_WORKER_TELEMETRY_QUERY_SOURCE) === 'summaries' &&
    !bindings.PROVON_TELEMETRY_SUMMARY_QUEUE
  ) {
    issues.push(
      'PROVON_TELEMETRY_QUERY_SOURCE="summaries" requires PROVON_TELEMETRY_SUMMARY_QUEUE in telemetry writer Workers',
    );
  }
}

class WorkerConfigError extends Error {
  constructor(issues: string[]) {
    super(`Provon worker configuration is invalid: ${issues.join('; ')}.`);
    this.name = 'WorkerConfigError';
  }
}
