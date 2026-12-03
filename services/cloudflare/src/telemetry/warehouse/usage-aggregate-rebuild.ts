import { D1MeteredUsageLedger } from '@provon/metering-store/usage/d1-metered-usage-ledger';
import type { RebuildUsageAggregatesResult } from '@provon/metering-store/usage/ledger';
import { rebuildUsageAggregates } from '@provon/api/bindings/usage-aggregate-rebuild';
import { queryRawUsageFactDailyTotals } from '@provon/telemetry-store/usage/usage-fact-totals';
import { telemetryOrgTables } from '@provon/telemetry-store/schema/org-tables';
import type { TelemetryQueryExecutor } from '@provon/telemetry-store/sql/query-executor';
import { createWorkerMeteringDb } from '../../platform/d1/metering-db.js';

export interface WorkerUsageAggregateRebuildInput {
  readonly organizationId: string;
  /** Inclusive UTC day range; scope to one full billing period. */
  readonly startDay: string;
  readonly endDay: string;
  /** Period anchor (UTC natural-month start for OSS). */
  readonly periodStart: number;
}

/**
 * On-demand Cloudflare aggregate rebuild: reads authoritative raw daily totals
 * through Basin SQL and overwrites the D1 daily/period accumulators. Invoked
 * manually from the maintenance Worker only; there is no scheduled job.
 */
export function createWorkerUsageAggregateRebuilder(input: {
  readExecutor: TelemetryQueryExecutor;
  meteringDb: D1Database;
}) {
  const ledger = new D1MeteredUsageLedger(
    createWorkerMeteringDb({ PROVON_METERING_DB: input.meteringDb }),
  );
  return {
    rebuild(request: WorkerUsageAggregateRebuildInput): Promise<RebuildUsageAggregatesResult> {
      const { usageFactsTable } = telemetryOrgTables(request.organizationId);
      return rebuildUsageAggregates({
        organizationId: request.organizationId,
        startDay: request.startDay,
        endDay: request.endDay,
        periodStart: request.periodStart,
        ledger,
        readRawDailyTotals: () =>
          queryRawUsageFactDailyTotals(input.readExecutor, usageFactsTable, {
            organizationId: request.organizationId,
            startDay: request.startDay,
            endDay: request.endDay,
          }),
      });
    },
  };
}
