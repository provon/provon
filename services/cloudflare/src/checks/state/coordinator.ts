import type { CheckTaskProgress, CheckDispatchOutcome, CheckTask } from '@provon/api/checks/tasks';
import {
  enqueueTask,
  claimTask,
  recoverExpiredTask,
  renewTaskLease,
  settleTask,
  type CheckTaskState,
  type CheckTaskReceipt,
  type CheckTaskClaim,
} from '@provon/api/checks/task-state';
import { CHECK_TASK_LOCK_MS } from '../../platform/check-tasks.js';

export interface ChecksCoordinatorStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}
export interface ChecksDispatchQueue {
  send(job: CheckTask, options?: { delaySeconds?: number }): Promise<unknown>;
}

const STATE_KEY = 'coordination';
const DELIVERY_RECOVERY_MS = 60_000;
const MAX_ATTEMPTS = 11;

/** Serialized by the DO wrapper. Alarms recover delivery only, never execute check. */
export class ChecksCoordinator {
  constructor(
    private readonly storage: ChecksCoordinatorStorage,
    private readonly queue: ChecksDispatchQueue,
    private readonly now: () => number = Date.now,
  ) {}

  async schedule(job: CheckTask): Promise<CheckDispatchOutcome> {
    const current = await this.read();
    const result = enqueueTask(current, job, MAX_ATTEMPTS);
    if (!result.outcome.scheduled) return result.outcome;
    await this.persist(result.state);
    if (result.state.status === 'pending') await this.deliver(result.state);
    return result.outcome;
  }

  async status(revision: string): Promise<CheckTaskProgress | null> {
    const state = await this.read();
    if (!state) return null;
    if (state.nextJob?.revision === revision) return { status: 'pending', error: null };
    if (state.job.revision !== revision) return { status: 'superseded', error: null };
    return {
      status: state.status === 'dead_letter' ? 'failed' : state.status,
      error: state.lastError,
    };
  }

  async claim(revision: string): Promise<CheckTaskClaim> {
    const current = await this.read();
    const result = claimTask(current, {
      revision,
      now: this.now(),
      lockMs: CHECK_TASK_LOCK_MS,
      receipt: crypto.randomUUID(),
    });
    if (result.state !== current) {
      await this.persist(result.state);
      if (result.claim.state !== 'claimed' && result.state?.status === 'pending')
        await this.deliver(result.state);
    }
    return result.claim;
  }

  async renew(receipt: CheckTaskReceipt): Promise<boolean> {
    const renewed = renewTaskLease(await this.read(), receipt, {
      now: this.now(),
      lockMs: CHECK_TASK_LOCK_MS,
    });
    if (!renewed) return false;
    await this.persist(renewed);
    return true;
  }

  async complete(receipt: CheckTaskReceipt): Promise<void> {
    const current = await this.read();
    const next = settleTask(current, receipt, { now: this.now() });
    if (next === current) return;
    await this.persist(next);
    if (next?.status === 'pending') await this.deliver(next);
  }

  async fail(receipt: CheckTaskReceipt, error: string, retryable: boolean) {
    const current = await this.read();
    const delaySeconds = Math.min(2 ** Math.max(0, (current?.attempts ?? 1) - 1), 60);
    const next = settleTask(current, receipt, {
      now: this.now(),
      error,
      retryable,
      retryDelayMs: delaySeconds * 1_000,
    });
    if (next === current) return { retrying: false, delaySeconds: 0 };
    await this.persist(next);
    const retrying = next?.status === 'pending' && next.job.revision === receipt.revision;
    // A replacement has no existing Queue message: completion/failure must deliver it.
    if (next?.status === 'pending' && !retrying) await this.deliver(next);
    return { retrying, delaySeconds: retrying ? delaySeconds : 0 };
  }

  async alarm(): Promise<void> {
    const current = await this.read();
    if (!current) {
      await this.storage.deleteAlarm();
      return;
    }
    const next = recoverExpiredTask(current, this.now());
    await this.persist(next);
    if (next.status === 'pending') await this.deliver(next);
  }

  private async read(): Promise<CheckTaskState | null> {
    return (await this.storage.get<CheckTaskState | null>(STATE_KEY)) ?? null;
  }

  private async persist(state: CheckTaskState | null): Promise<void> {
    // Arm before write: a crash after persistence cannot leave pending work without a wake-up.
    if (state && state.status !== 'dead_letter') {
      await this.storage.setAlarm(
        state.status === 'in_progress'
          ? state.lockedUntil!
          : Math.max(this.now(), state.nextRunAt) + DELIVERY_RECOVERY_MS,
      );
    }
    await this.storage.put(STATE_KEY, state);
    if (!state || state.status === 'dead_letter') await this.storage.deleteAlarm();
  }

  private async deliver(state: CheckTaskState): Promise<void> {
    const delaySeconds = Math.min(
      86_400,
      Math.max(0, Math.ceil((state.nextRunAt - this.now()) / 1_000)),
    );
    await this.queue.send(state.job, delaySeconds > 0 ? { delaySeconds } : undefined);
  }
}
