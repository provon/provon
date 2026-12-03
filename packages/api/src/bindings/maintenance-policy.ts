/**
 * Neutral seam for the `provon-maintenance` Cron Worker.
 *
 * The public Worker runs the neutral data-retention, metadata-store maintenance
 * and finding-sync tasks. Commercial deployments (private SaaS) append their own
 * metering / reconciliation tasks through this narrow port without forking the
 * neutral task runner or mutating its task ordering.
 *
 * Tasks fail independently: a commercial task error is recorded and logged;
 * the aggregate rethrows only after every task has attempted to run, mirroring
 * the neutral runner's error policy.
 */

export interface WorkerScheduledTaskContext {
  /** Raw deployment bindings (secret-backed values are never logged by this port). */
  readonly env: Record<string, unknown>;
  /** Monotonic wall-clock epoch supplied by the runner. */
  readonly nowMs: number;
  /** Detaches a promise into the Worker lifecycle. */
  waitUntil(task: Promise<unknown>): void;
  /** Structured log sink provided by the runner. */
  log(line: string): void;
}

export interface WorkerScheduledTaskResult {
  readonly ok: boolean;
  readonly summary: string;
}

export interface WorkerScheduledTask {
  /** Stable task name used in logs and failure aggregates. */
  readonly name: string;
  run(context: WorkerScheduledTaskContext): Promise<WorkerScheduledTaskResult>;
}

/**
 * Normalizes an optional task list into a stable array. Undefined and empty
 * inputs both produce `[]` so the runner never has to special-case a missing
 * commercial policy.
 */
export function normalizeWorkerScheduledTasks(
  tasks: readonly WorkerScheduledTask[] | undefined,
): WorkerScheduledTask[] {
  return (tasks ?? []).filter((task) => typeof task?.run === 'function');
}
