import type { MaintenanceEnv } from '../env.js';
import type {
  WorkerScheduledTask,
  WorkerScheduledTaskContext,
} from '@provon/api/bindings/maintenance-policy';
import { getMaintenanceRuntime, type MaintenanceCompositionOptions } from './composition.js';
import {
  runMetaStoreMaintenanceScheduledTick,
  runUsageReceiptPruneScheduledTick,
  runUsageRecoveryScheduledTick,
} from './jobs.js';

export async function handleMaintenance(
  event: ScheduledController,
  env: MaintenanceEnv,
  options: MaintenanceCompositionOptions = {},
): Promise<void> {
  const runtime = await getMaintenanceRuntime(env, options);
  const failures: ScheduledTaskFailure[] = [];

  await runScheduledTask('data-retention', failures, () => runtime.runDataRetentionOnce());
  await runScheduledTask('meta-store-maintenance', failures, () =>
    runMetaStoreMaintenanceScheduledTick(env),
  );
  await runScheduledTask('usage-recovery', failures, () => runUsageRecoveryScheduledTick(env));
  await runScheduledTask('usage-receipt-prune', failures, () =>
    runUsageReceiptPruneScheduledTick(env),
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
    throw new Error(`scheduled task ${task.name} reported failure: ${result.summary}`);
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
    await task();
    console.info('[provon.worker.scheduled] task completed', {
      task: name,
      durationMs: Date.now() - startedAt,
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

function formatScheduledTaskError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}
