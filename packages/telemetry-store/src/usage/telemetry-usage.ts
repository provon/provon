/**
 * Neutral telemetry usage facts (span/log/metric counts). Commercial plan limits and
 * wallet debits live in the private SaaS repository; this package only reports facts.
 */
export interface TelemetryUsageSummary {
  periodStart: number;
  periodEnd: number;
  spans: number;
  logs: number;
  metrics: number;
  dataEvents: number;
}

export interface TelemetryUsageQueryService {
  getTelemetryUsage(input: {
    organizationId: string;
    projectIds: readonly string[];
    start: Date;
    end: Date;
  }): Promise<TelemetryUsageSummary>;
}
