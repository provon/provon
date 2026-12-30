import { runMetaStoreMaintenance } from '@provon/meta-store/maintenance/meta-store-maintenance';
import { D1MeteredUsageLedger } from '@provon/metering-store/usage/d1-metered-usage-ledger';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import { createWorkerMeteringDb } from '../platform/d1/metering-db.js';
import type { MaintenanceEnv } from '../env.js';
import { createWorkerUsageRecorder } from '../telemetry/warehouse/usage-sink.js';

export type WorkerScheduledBindings = MaintenanceEnv;

export async function runMetaStoreMaintenanceScheduledTick(
  env: WorkerScheduledBindings,
): Promise<void> {
  await runMetaStoreMaintenance(createWorkerMetaDb(env), { batchSize: 1_000 });
}

/** Deletes expired, acknowledged receipts. Pending deliveries are never pruned. */
export async function runUsageReceiptPruneScheduledTick(
  env: WorkerScheduledBindings,
): Promise<{ deleted: number }> {
  if (!env.PROVON_METERING_DB) return { deleted: 0 };
  const ledger = new D1MeteredUsageLedger(createWorkerMeteringDb(env));
  return ledger.pruneUsageReceipts({});
}

export async function runUsageRecoveryScheduledTick(
  env: WorkerScheduledBindings,
): Promise<{ delivered: number }> {
  if (!env.PROVON_METERING_DB) return { delivered: 0 };
  return createWorkerUsageRecorder(env).recoverPendingUsageFacts(100);
}
