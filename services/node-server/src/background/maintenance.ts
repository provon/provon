import type { GatewayUsageMaintenance } from '@provon/api/host/assembly';
import type { MeteredUsageLedger } from '@provon/metering-store/usage/ledger';
import type { WarehouseUsageRecorder } from '@provon/api/bindings/warehouse-usage-recorder';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { runMetaStoreMaintenance } from '@provon/meta-store/maintenance/meta-store-maintenance';
import type {
  BackgroundRuntimeConfig,
  GatewayStaleReservationConfig,
} from '../config/environment.js';
import {
  startPeriodicTask,
  type PeriodicTaskHandle,
  type PeriodicTaskLease,
} from './scheduler/periodic-task.js';

export function startMetaStoreMaintenanceLoop(
  db: MetaDb,
  config: BackgroundRuntimeConfig['metaStoreMaintenance'],
  lease?: PeriodicTaskLease,
): PeriodicTaskHandle | null {
  if (config.intervalMs === 0) return null;
  return startPeriodicTask({
    intervalMs: config.intervalMs,
    runImmediately: false,
    onErrorLabel: '[meta-store-maintenance] tick failed',
    ...(lease ? { lease } : {}),
    tick: () => runMetaStoreMaintenance(db, { batchSize: config.batchSize }),
  });
}

export function startUsageReceiptMaintenanceLoop(dependencies: {
  readonly usageLedger: MeteredUsageLedger;
  readonly usageRecorder: WarehouseUsageRecorder;
  readonly intervalMs: number;
  readonly lease?: PeriodicTaskLease;
}): PeriodicTaskHandle | null {
  if (dependencies.intervalMs === 0) return null;
  return startPeriodicTask({
    intervalMs: dependencies.intervalMs,
    runImmediately: true,
    onErrorLabel: '[usage-receipt-maintenance] tick failed',
    ...(dependencies.lease ? { lease: dependencies.lease } : {}),
    tick: async (stopped) => {
      const errors: unknown[] = [];
      try {
        await dependencies.usageRecorder.recoverPendingUsageFacts(100);
      } catch (error) {
        errors.push(error);
      }
      try {
        const result = await dependencies.usageLedger.pruneUsageReceipts({});
        if (!stopped() && result.deleted > 0)
          console.info('[usage-receipt-maintenance] removed expired receipts', result);
      } catch (error) {
        errors.push(error);
      }
      if (errors.length > 0) throw new AggregateError(errors, 'Usage receipt maintenance failed');
    },
  });
}

export function startGatewayUsageStaleReservationLoop(dependencies: {
  readonly gatewayUsageMaintenance?: GatewayUsageMaintenance;
  readonly staleReservationConfig: GatewayStaleReservationConfig;
  readonly lease?: PeriodicTaskLease;
}): PeriodicTaskHandle | null {
  const maintenance = dependencies.gatewayUsageMaintenance;
  const config = dependencies.staleReservationConfig;
  if (!maintenance || !config.enabled || config.intervalMs === 0) return null;
  return startPeriodicTask({
    intervalMs: config.intervalMs,
    runImmediately: true,
    onErrorLabel: '[gateway-usage-reconciliation] tick failed',
    ...(dependencies.lease ? { lease: dependencies.lease } : {}),
    tick: async (stopped) => {
      const result = await maintenance.releaseStaleReservations({
        olderThanMs: config.olderThanMs,
        nowMs: Date.now(),
        limit: config.limit,
      });
      if (!stopped() && (result.cancelled > 0 || result.releasedValue > 0)) {
        console.info('[gateway-usage-reconciliation] released stale reservations', result);
      }
    },
  });
}
