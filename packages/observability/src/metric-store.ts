import type { OTelMetricPoint } from '@provon/telemetry-schema';
import type { TelemetryAppendOptions } from './telemetry-append.js';
import type { EventDateRange } from './event-date.js';

export interface MetricReadModel {
  metric_name: string;
  description: string | null;
  unit: string | null;
  type: OTelMetricPoint['type'];
  start_time_ms: number | null;
  time_ms: number;
  scope_name: string | null;
  value: number | null;
  count: number | string | null;
  sum: number | null;
  min: number | null;
  max: number | null;
}

export interface ListMetricOptions {
  cursor?: MetricListCursor;
  limit?: number;
  startMs?: number;
  endMs?: number;
  eventDate?: EventDateRange;
  metricNames?: string[];
}

export interface MetricListCursor {
  timeMs: number;
  metricName: string;
  id: string;
}

export interface ListMetricResult {
  metrics: MetricReadModel[];
  pagination: {
    limit: number;
    nextCursor: MetricListCursor | null;
  };
}

export interface MetricStore {
  /**
   * Appends schema-validated, normalized metric points. Ingestion boundaries
   * should call normalizeTelemetryMetric before reaching store implementations.
   */
  appendMetrics(
    projectId: string,
    metrics: OTelMetricPoint[],
    options?: TelemetryAppendOptions,
  ): Promise<void>;
  listMetrics(projectId: string, opts?: ListMetricOptions): Promise<ListMetricResult>;
  countMetrics(projectId: string): Promise<number>;
  clearMetrics(projectId: string): Promise<void>;
}
