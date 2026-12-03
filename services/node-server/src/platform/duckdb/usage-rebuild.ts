import { queryRawUsageFactDailyTotals } from '@provon/telemetry-store/usage/usage-fact-totals';
import { rebuildUsageAggregates } from '@provon/api/bindings/usage-aggregate-rebuild';
import { DEFAULT_USAGE_FACTS_TABLE } from '@provon/telemetry-store/schema/table-names';
import type { TelemetryDbConfig } from '@provon/telemetry-store/config';
import { resolveTenantTelemetryDbConfig } from '@provon/telemetry-store/tenant/tenant-telemetry';
import type {
  MeteredUsageLedger,
  RebuildUsageAggregatesResult,
} from '@provon/metering-store/usage/ledger';
import type { DuckDBConnectionManager } from './connections.js';
import { createSchemaInitializedDuckDBExecutor } from './schema.js';

export interface RebuildOrganizationUsageInput {
  readonly organizationId: string;
  /** Inclusive UTC day range; scope to one full billing period. */
  readonly startDay: string;
  readonly endDay: string;
  /** Period anchor (OSS: UTC natural-month start). */
  readonly periodStart: number;
}

/**
 * Manually-triggered aggregate rebuild for one organization/period. Reads the
 * authoritative raw daily totals from the org's DuckDB warehouse and overwrites
 * the libSQL daily/period accumulators. There is no scheduled reconciliation;
 * this is an on-demand repair entry only.
 */
export function createUsageAggregateRebuilder(
  baseConfig: TelemetryDbConfig,
  connections: DuckDBConnectionManager,
  ledger: MeteredUsageLedger,
) {
  return {
    async rebuild(input: RebuildOrganizationUsageInput): Promise<RebuildUsageAggregatesResult> {
      const tenantConfig = await resolveTenantTelemetryDbConfig(baseConfig, input.organizationId);
      const connection = connections.createExecutor({ localPath: tenantConfig.localPath });
      try {
        const executor = createSchemaInitializedDuckDBExecutor(connection);
        const usageFactsTable =
          (tenantConfig as { usageFactsTable?: string }).usageFactsTable ??
          DEFAULT_USAGE_FACTS_TABLE;
        return await rebuildUsageAggregates({
          organizationId: input.organizationId,
          startDay: input.startDay,
          endDay: input.endDay,
          periodStart: input.periodStart,
          ledger,
          readRawDailyTotals: () =>
            queryRawUsageFactDailyTotals(executor, usageFactsTable, {
              organizationId: input.organizationId,
              startDay: input.startDay,
              endDay: input.endDay,
            }),
        });
      } finally {
        connections.closeExecutor(connection);
      }
    },
  };
}
