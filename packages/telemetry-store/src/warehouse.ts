import type { DataRetentionMaintenanceStats } from '@provon/observability/data-retention';
import type { TelemetryAppendSource } from '@provon/observability/telemetry-append';
import type { IcebergRetentionExecutor } from './retention/iceberg-retention.js';

import type { RawUsageFactRow } from './usage/usage-fact-row.js';

export const TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER =
  'x-provon-telemetry-warehouse-organization-id';

export interface TelemetryWarehouseRows {
  readonly spans?: readonly Record<string, unknown>[];
  readonly logs?: readonly Record<string, unknown>[];
  readonly metrics?: readonly Record<string, unknown>[];
  readonly traceSummaries?: readonly Record<string, unknown>[];
  readonly usageFacts?: readonly RawUsageFactRow[];
}

export interface TelemetryWarehouseAppendRequest {
  readonly organizationId: string;
  readonly rows: TelemetryWarehouseRows;
  readonly sources?: readonly TelemetryAppendSource[];
}

export interface TelemetryWarehouseAppendResult {
  readonly rowsAppended: number;
}

export interface TelemetryWarehouseExecutor extends IcebergRetentionExecutor {
  appendRows(request: TelemetryWarehouseAppendRequest): Promise<TelemetryWarehouseAppendResult>;
}

export function normalizeTelemetryWarehouseAppendResult(
  payload: unknown,
): TelemetryWarehouseAppendResult {
  if (!payload || typeof payload !== 'object') return { rowsAppended: 0 };
  const rowsAppended = finiteNumber((payload as Record<string, unknown>).rowsAppended);
  return { rowsAppended: rowsAppended ?? 0 };
}

export function normalizeTelemetryWarehouseMaintenanceStats(
  value: unknown,
): { maintenance?: Partial<DataRetentionMaintenanceStats> } | Record<string, never> {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  const icebergDataFilesDeleted = finiteNumber(record.icebergDataFilesDeleted);
  const icebergRowsDeleted = finiteNumber(record.icebergRowsDeleted);
  const icebergManifestFilesWritten = finiteNumber(record.icebergManifestFilesWritten);
  const icebergSnapshotsCommitted = finiteNumber(record.icebergSnapshotsCommitted);
  const icebergFileDeleteLimitReached = finiteNumber(record.icebergFileDeleteLimitReached);
  return {
    maintenance: {
      ...(icebergDataFilesDeleted === undefined ? {} : { icebergDataFilesDeleted }),
      ...(icebergRowsDeleted === undefined ? {} : { icebergRowsDeleted }),
      ...(icebergManifestFilesWritten === undefined ? {} : { icebergManifestFilesWritten }),
      ...(icebergSnapshotsCommitted === undefined ? {} : { icebergSnapshotsCommitted }),
      ...(icebergFileDeleteLimitReached === undefined ? {} : { icebergFileDeleteLimitReached }),
    },
  };
}

export function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
