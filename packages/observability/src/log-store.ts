import type { OTelLogRecord } from '@provon/telemetry-schema';
import type { TelemetryAppendOptions } from './telemetry-append.js';
import type { EventDateRange } from './event-date.js';

export interface ListLogOptions {
  cursor?: LogListCursor;
  limit?: number;
  traceId?: string;
  eventName?: string;
  startMs?: number;
  endMs?: number;
  eventDate?: EventDateRange;
  ids?: string[];
}

export interface LogListCursor {
  timeMs: number;
  id: string;
}

export interface ListLogResult {
  logs: OTelLogRecord[];
  pagination: {
    limit: number;
    nextCursor: LogListCursor | null;
  };
}

export interface LogStore {
  /**
   * Appends schema-validated, normalized log records. Ingestion boundaries should
   * call normalizeTelemetryLog before reaching store implementations.
   */
  appendLogs(
    projectId: string,
    logs: OTelLogRecord[],
    options?: TelemetryAppendOptions,
  ): Promise<void>;
  listLogs(projectId: string, opts?: ListLogOptions): Promise<ListLogResult>;
  countLogs(projectId: string): Promise<number>;
  clearLogs(projectId: string): Promise<void>;
}
