import type { TelemetryDbConfig } from '@provon/telemetry-store/config';
import { createDuckDBConversationEvidenceQueryService } from '@provon/telemetry-store/queries/conversation-evidence-query-service';
import { createDuckDBAnalysisRunQueryService } from '@provon/telemetry-store/queries/analysis-run-query-service';
import { createDuckDBLogStore } from '@provon/telemetry-store/logs/log-store';
import { createDuckDBMetricStore } from '@provon/telemetry-store/metrics/metric-store';
import { createDuckDBTelemetryDashboardQueryService } from '@provon/telemetry-store/queries/dashboards/dashboard-query-service';
import { createDuckDBTelemetrySummaryQueryService } from '@provon/telemetry-store/queries/telemetry-summary-query-service';
import { createDuckDBTelemetryUsageQueryService } from '@provon/telemetry-store/queries/telemetry-usage-query-service';
import { createDuckDBTraceStore } from '@provon/telemetry-store/traces/trace-store';
import type { DuckDBConnectionManager } from './connections.js';
import {
  createTenantAwareObservabilityServices,
  type ObservabilityServices,
} from '@provon/telemetry-store/tenant/tenant-telemetry';
import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';
import { createSchemaInitializedDuckDBExecutor } from './schema.js';
import { DEFAULT_MAX_READ_CONNECTIONS } from './query-executor.js';

export interface ObservabilityServicesOptions {
  /**
   * Read connections per telemetry database. Under organization isolation one
   * executor is opened per tenant, so this multiplies; lower it when many
   * organizations are active on one process.
   */
  readonly readConnections?: number;
}

export function createObservabilityServices(
  duckdb: TelemetryDbConfig,
  duckDBConnections: DuckDBConnectionManager,
  projectOrganizations: ProjectOrganizationResolver,
  options: ObservabilityServicesOptions = {},
): ObservabilityServices {
  return createTenantAwareObservabilityServices(duckdb, projectOrganizations, (tenantDuckdb) => {
    const connection = duckDBConnections.createExecutor({
      localPath: tenantDuckdb.localPath,
      ...(options.readConnections === undefined
        ? {}
        : { readConnections: options.readConnections }),
    });
    const executor = createSchemaInitializedDuckDBExecutor(connection);
    const readConnections = options.readConnections ?? DEFAULT_MAX_READ_CONNECTIONS;
    return {
      traceStore: createDuckDBTraceStore({
        table: tenantDuckdb.spansTable,
        executor,
      }),
      summaryQueryService: createDuckDBTelemetrySummaryQueryService({
        spansTable: tenantDuckdb.spansTable,
        executor,
      }),
      conversationEvidenceQueryService: createDuckDBConversationEvidenceQueryService({
        table: tenantDuckdb.spansTable,
        executor,
      }),
      analysisRunHistory: createDuckDBAnalysisRunQueryService({
        table: tenantDuckdb.spansTable,
        executor,
      }),
      dashboardQueryService: createDuckDBTelemetryDashboardQueryService({
        executor,
        maxConcurrentWidgets: readConnections,
      }),
      logStore: createDuckDBLogStore({
        logsTable: tenantDuckdb.logsTable,
        executor,
      }),
      metricStore: createDuckDBMetricStore({
        metricsTable: tenantDuckdb.metricsTable,
        executor,
      }),
      telemetryUsageQueryService: createDuckDBTelemetryUsageQueryService({
        spansTable: tenantDuckdb.spansTable,
        logsTable: tenantDuckdb.logsTable,
        metricsTable: tenantDuckdb.metricsTable,
        executor,
      }),
      dispose: () => duckDBConnections.closeExecutor(connection),
    };
  });
}
