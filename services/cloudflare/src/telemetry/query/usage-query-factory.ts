import type { TelemetryUsageQueryService } from '@provon/telemetry-store/usage/telemetry-usage';
import { createDuckDBTelemetryUsageQueryService } from '@provon/telemetry-store/queries/telemetry-usage-query-service';
import {
  telemetryOrgTables,
  type TelemetryOrgTableNames,
} from '@provon/telemetry-store/schema/org-tables';
import type { TelemetryQueryExecutor } from '@provon/telemetry-store/sql/query-executor';
import { createWorkerBasinSqlExecutor } from './basin-sql-executor.js';
import { missingSourceTablesAsEmptyExecutor } from '../assembly.js';
import type { BasinSqlTelemetryConfig } from '../../config/worker-config.js';

/**
 * Neutral org-scoped telemetry usage facts over a read-only SQL executor. Missing
 * source tables resolve to an empty result rather than failing the request; the
 * commercial layer still treats an unbound deployment as undefined instead of
 * pretending zero facts were measured.
 */
export function createWorkerTelemetryUsageQueryService(
  readExecutor: TelemetryQueryExecutor,
  tableNames: TelemetryOrgTableNames,
): TelemetryUsageQueryService {
  return {
    async getTelemetryUsage(input) {
      const tables = telemetryOrgTables(input.organizationId, tableNames);
      const service = createDuckDBTelemetryUsageQueryService({
        executor: missingSourceTablesAsEmptyExecutor(readExecutor, [
          tables.spansTable,
          tables.logsTable,
          tables.metricsTable,
        ]),
        tableShape: 'append-only',
        spansTable: tables.spansTable,
        logsTable: tables.logsTable,
        metricsTable: tables.metricsTable,
      });
      return service.getTelemetryUsage(input);
    },
  };
}

/**
 * Minimal Cloudflare R2 read adapter for the neutral telemetry usage facts port.
 */
export function createWorkerBasinTelemetryUsageQueryService(
  config: BasinSqlTelemetryConfig,
  fetchImpl?: typeof fetch,
): TelemetryUsageQueryService {
  const readExecutor = createWorkerBasinSqlExecutor(config, fetchImpl);
  return createWorkerTelemetryUsageQueryService(readExecutor, {
    spansTable: config.spansTable,
    logsTable: config.logsTable,
    metricsTable: config.metricsTable,
  });
}
