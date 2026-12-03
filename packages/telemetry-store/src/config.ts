export interface TelemetryTablesConfig {
  readonly spansTable: string;
  readonly logsTable: string;
  readonly metricsTable: string;
}

export interface TelemetryDbConfig extends TelemetryTablesConfig {
  readonly kind: 'duckdb';
  readonly localPath: string;
  readonly tenantIsolation?: TelemetryTenantIsolationConfig;
}

export type TelemetryTenantIsolationMode = 'shared' | 'organization';

export interface TelemetryTenantIsolationConfig {
  readonly mode: TelemetryTenantIsolationMode;
}

export {
  DEFAULT_LOGS_TABLE as DEFAULT_TELEMETRY_LOGS_TABLE,
  DEFAULT_METRICS_TABLE as DEFAULT_TELEMETRY_METRICS_TABLE,
  DEFAULT_SPANS_TABLE as DEFAULT_TELEMETRY_SPANS_TABLE,
} from './schema/table-names.js';
