import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { markOrganizationTelemetryMutation } from '@provon/meta-store/observability/project-retention-store';
import type { TelemetryWarehouseRows } from '@provon/telemetry-store/warehouse';
import type { WorkerTelemetryWarehouseExecutorOptions } from '../warehouse/executor.js';

const RETENTION_ROW_KEYS = [
  'spans',
  'logs',
  'metrics',
  'traceSummaries',
] as const satisfies readonly (keyof TelemetryWarehouseRows)[];

export function telemetryMutationTrackingExecutorOptions(
  metaDb: MetaDb,
): WorkerTelemetryWarehouseExecutorOptions {
  return {
    onAppendCommitted: async (request) => {
      const oldestEventDate = oldestRetentionEventDate(request.rows);
      if (!oldestEventDate) return;
      await markOrganizationTelemetryMutation(metaDb, {
        organizationId: request.organizationId,
        oldestEventDate,
        mutatedAt: Date.now(),
      });
    },
  };
}

function oldestRetentionEventDate(rows: TelemetryWarehouseRows): string | undefined {
  let containsRetentionRows = false;
  let oldest: string | undefined;
  for (const key of RETENTION_ROW_KEYS) {
    for (const row of rows[key] ?? []) {
      containsRetentionRows = true;
      const eventDate = row['event_date'];
      if (typeof eventDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) continue;
      if (!oldest || eventDate < oldest) oldest = eventDate;
    }
  }
  if (!containsRetentionRows) return undefined;
  return oldest ?? '0000-01-01';
}
