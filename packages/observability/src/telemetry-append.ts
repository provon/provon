/**
 * Optional write-side provenance attached to telemetry append calls.
 *
 * The OTLP async worker uses this to carry stable job/range identities from
 * raw ingest jobs into append-only warehouses. Stores that do not need physical
 * append idempotency can ignore the options.
 */
export interface TelemetryAppendSource {
  readonly jobId: string;
  readonly idempotencyKey: string;
  readonly firstRecordIndex: number;
  readonly recordCount: number;
}

export interface TelemetryAppendOptions {
  readonly sources?: readonly TelemetryAppendSource[];
}
