import { DurableObject } from 'cloudflare:workers';
import type { CheckTask } from '@provon/api/checks/tasks';
import type { CheckTaskReceipt } from '@provon/api/checks/task-state';
import type { ChecksEnv } from '../env.js';
import { ChecksCoordinator } from './state/coordinator.js';

export class ChecksCoordinatorDurableObject extends DurableObject<
  Pick<ChecksEnv, 'PROVON_CHECKS_QUEUE'>
> {
  private readonly coordinator: ChecksCoordinator;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Pick<ChecksEnv, 'PROVON_CHECKS_QUEUE'>) {
    super(ctx, env);
    this.coordinator = new ChecksCoordinator(ctx.storage, env.PROVON_CHECKS_QUEUE);
  }

  schedule(job: CheckTask) {
    return this.serial(() => this.coordinator.schedule(job));
  }
  status(revision: string) {
    return this.serial(() => this.coordinator.status(revision));
  }
  claim(revision: string) {
    return this.serial(() => this.coordinator.claim(revision));
  }
  renew(receipt: CheckTaskReceipt) {
    return this.serial(() => this.coordinator.renew(receipt));
  }
  complete(receipt: CheckTaskReceipt) {
    return this.serial(() => this.coordinator.complete(receipt));
  }
  fail(receipt: CheckTaskReceipt, error: string, retryable: boolean) {
    return this.serial(() => this.coordinator.fail(receipt, error, retryable));
  }
  override alarm() {
    return this.serial(() => this.coordinator.alarm());
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.catch(() => undefined);
    return result;
  }
}
