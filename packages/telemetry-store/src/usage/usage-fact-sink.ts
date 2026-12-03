import type { TelemetryAppendSource } from '@provon/observability/telemetry-append';
import type { RawUsageFactRow } from './usage-fact-row.js';

export interface UsageFactAppendInput {
  readonly organizationId: string;
  readonly rows: readonly RawUsageFactRow[];
  /**
   * Append-source coverage for backends that dedupe by source range
   * (the Iceberg warehouse). Primary-key backends (DuckDB) ignore it.
   */
  readonly sources?: readonly TelemetryAppendSource[];
}

/** Raw usage-fact sink; the metering aggregate ledger is a separate store. */
export interface UsageFactSink {
  appendUsageFacts(input: UsageFactAppendInput): Promise<void>;
}
