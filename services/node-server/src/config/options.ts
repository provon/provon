export interface ServerConfigOverrides {
  port?: number;
  host?: string;
  /** Control-plane libSQL URL. Defaults to `libsql:.provon/data/meta.db`. */
  dbUrl?: string;
  /** Auth token for remote libSQL. */
  authToken?: string;
  /** Metered usage libSQL URL. Defaults to `libsql:.provon/data/metering.db`. */
  meteringDbUrl?: string;
  /** Auth token for the remote metering libSQL database. */
  meteringAuthToken?: string;
  /** Local DuckDB telemetry URL. Defaults to `duckdb:.provon/data/telemetry.duckdb`. */
  telemetryDbUrl?: string;
  /** Local blob directory for payloads that should not live inside SQLite. */
  blobDir?: string;
  /** Package version string reported by /healthz. */
  version?: string;
  /** Disables production-only startup work and permits persisted local auth secrets. */
  development?: boolean;
}
