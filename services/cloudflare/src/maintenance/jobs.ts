import type { FindingWorkItemSyncResult } from '@provon/diagnostics/work-items';
import { runMetaStoreMaintenance } from '@provon/meta-store/maintenance/meta-store-maintenance';
import { D1MeteredUsageLedger } from '@provon/metering-store/usage/d1-metered-usage-ledger';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import { createWorkerMeteringDb } from '../platform/d1/metering-db.js';
import type { MaintenanceEnv } from '../env.js';
import type { MaintenanceRuntime } from './composition.js';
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

export interface FindingWorkItemSyncProjectFailure {
  readonly projectId: string;
  readonly error: unknown;
  readonly result?: FindingWorkItemSyncResult;
}

export interface FindingWorkItemSyncTickResult {
  readonly failures: readonly FindingWorkItemSyncProjectFailure[];
}

export async function runFindingWorkItemSyncScheduledTick(
  runtime: MaintenanceRuntime,
): Promise<FindingWorkItemSyncTickResult> {
  const syncer = runtime.findingWorkItemSyncService;
  const workspaceStore = runtime.workspaceStore;
  if (!syncer || !workspaceStore) return { failures: [] };
  const projects = await workspaceStore.listProjects();
  const failures: FindingWorkItemSyncProjectFailure[] = [];
  for (const project of projects) {
    try {
      const result = await syncer.sync(project.id, { limit: 25 });
      if (result.failed > 0) {
        const error = new Error(
          `finding work item sync reported ${result.failed} failed of ${result.checked} checked (${result.updated} updated)`,
        );
        failures.push({ projectId: project.id, error, result });
        console.error('[finding-work-item-sync] project reported failed work items', {
          projectId: project.id,
          checked: result.checked,
          updated: result.updated,
          failed: result.failed,
        });
      }
    } catch (error) {
      failures.push({ projectId: project.id, error });
      console.error('[finding-work-item-sync] project sync failed', {
        projectId: project.id,
        error: formatProjectSyncError(error),
      });
    }
  }
  return { failures };
}

function formatProjectSyncError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

/**
 * Frequent cron that drains due webhook deliveries. The full maintenance cron
 * runs every six hours for the heavier reconciliation tasks; webhook retries
 * need minute-level latency, so this expression gets its own handler branch.
 */
export const WEBHOOK_DELIVERY_CRON = '*/1 * * * *';

/** Max due deliveries a single webhook cron invocation attempts. */
export const WEBHOOK_DELIVERY_BATCH = 20;

export interface WebhookDeliveryTickResult {
  readonly processed: number;
}

export async function runWebhookDeliveryScheduledTick(
  runtime: MaintenanceRuntime,
): Promise<WebhookDeliveryTickResult> {
  if (!runtime.webhookDelivery) return { processed: 0 };
  return runtime.webhookDelivery.processDue(WEBHOOK_DELIVERY_BATCH);
}
