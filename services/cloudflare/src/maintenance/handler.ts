import type { MaintenanceEnv } from '../env.js';
import type {
  WorkerScheduledTask,
  WorkerScheduledTaskContext,
} from '@provon/api/bindings/maintenance-policy';
import { getMaintenanceRuntime, type MaintenanceCompositionOptions } from './composition.js';
import {
  runFindingWorkItemSyncScheduledTick,
  runMetaStoreMaintenanceScheduledTick,
  runUsageReceiptPruneScheduledTick,
  runUsageRecoveryScheduledTick,
  runWebhookDeliveryScheduledTick,
  WEBHOOK_DELIVERY_CRON,
  type FindingWorkItemSyncTickResult,
} from './jobs.js';

export async function handleMaintenance(
  event: ScheduledController,
  env: MaintenanceEnv,
  options: MaintenanceCompositionOptions = {},
): Promise<void> {
  const runtime = await getMaintenanceRuntime(env, options);
  const failures: ScheduledTaskFailure[] = [];

  // The per-minute webhook cron runs only delivery draining; the heavier
  // six-hour maintenance tasks stay on the full cron path.
  if (event.cron === WEBHOOK_DELIVERY_CRON) {
    await runScheduledTask('webhook-delivery', failures, () =>
      runWebhookDeliveryScheduledTick(runtime),
    );
    throwScheduledFailures(failures);
    return;
  }

  await runScheduledTask('data-retention', failures, () => runtime.runDataRetentionOnce());
  await runScheduledTask('meta-store-maintenance', failures, () =>
    runMetaStoreMaintenanceScheduledTick(env),
  );
  await runScheduledTask('usage-recovery', failures, () => runUsageRecoveryScheduledTick(env));
  await runScheduledTask('usage-receipt-prune', failures, () =>
    runUsageReceiptPruneScheduledTick(env),
  );
  await runScheduledTask('finding-work-item-sync', failures, () =>
    runFindingWorkItemSyncScheduledTick(runtime),
  );
  // Safety net for the six-hour invocation; the per-minute cron normally
  // drains deliveries well before this point.
  await runScheduledTask('webhook-delivery', failures, () =>
    runWebhookDeliveryScheduledTick(runtime),
  );

  for (const task of runtime.extraScheduledTasks ?? []) {
    await runScheduledTask(task.name, failures, () => runExtraScheduledTask(task, env));
  }

  throwScheduledFailures(failures);
}

async function runExtraScheduledTask(
  task: WorkerScheduledTask,
  env: MaintenanceEnv,
): Promise<void> {
  const context: WorkerScheduledTaskContext = {
    env: env as unknown as Record<string, unknown>,
    nowMs: Date.now(),
    waitUntil: () => undefined,
    log: (line) => console.info('[provon.worker.scheduled.extra]', line),
  };
  const result = await task.run(context);
  if (!result.ok) {
    throw new Error(result.summary || `scheduled task ${task.name} reported failure`);
  }
}

function throwScheduledFailures(failures: ScheduledTaskFailure[]): void {
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((failure) => failure.error),
      `Provon scheduled maintenance failed: ${failures.map((failure) => failure.name).join(', ')}`,
    );
  }
}

interface ScheduledTaskFailure {
  readonly name: string;
  readonly error: unknown;
}

async function runScheduledTask(
  name: string,
  failures: ScheduledTaskFailure[],
  task: () => Promise<unknown>,
): Promise<void> {
  const startedAt = Date.now();
  try {
    const result = await task();
    if (isFindingWorkItemSyncTickResult(result)) {
      for (const failure of result.failures) {
        failures.push({
          name: `finding-work-item-sync:${failure.projectId}`,
          error: failure.error,
        });
      }
    }
    console.info('[provon.worker.scheduled] task completed', {
      task: name,
      durationMs: Date.now() - startedAt,
      projectFailures: isFindingWorkItemSyncTickResult(result) ? result.failures.length : 0,
    });
  } catch (error) {
    failures.push({ name, error });
    console.error('[provon.worker.scheduled] task failed', {
      task: name,
      durationMs: Date.now() - startedAt,
      error: formatScheduledTaskError(error),
    });
  }
}

function isFindingWorkItemSyncTickResult(value: unknown): value is FindingWorkItemSyncTickResult {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    Array.isArray((value as { failures?: unknown }).failures)
  );
}

function formatScheduledTaskError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}
