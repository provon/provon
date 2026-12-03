import { DurableObject } from 'cloudflare:workers';
import type { DiagnosticTask } from '@provon/api/diagnostics/tasks';
import type { DiagnosticTaskReceipt } from '@provon/api/diagnostics/task-state';
import type { DiagnosticsEnv } from '../env.js';
import { DiagnosticsCoordinator } from './state/coordinator.js';

export class DiagnosticsCoordinatorDurableObject extends DurableObject<
  Pick<DiagnosticsEnv, 'PROVON_DIAGNOSTICS_QUEUE'>
> {
  private readonly coordinator: DiagnosticsCoordinator;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Pick<DiagnosticsEnv, 'PROVON_DIAGNOSTICS_QUEUE'>) {
    super(ctx, env);
    this.coordinator = new DiagnosticsCoordinator(ctx.storage, env.PROVON_DIAGNOSTICS_QUEUE);
  }

  schedule(job: DiagnosticTask) {
    return this.serial(() => this.coordinator.schedule(job));
  }
  status(revision: string) {
    return this.serial(() => this.coordinator.status(revision));
  }
  claim(revision: string) {
    return this.serial(() => this.coordinator.claim(revision));
  }
  renew(receipt: DiagnosticTaskReceipt) {
    return this.serial(() => this.coordinator.renew(receipt));
  }
  complete(receipt: DiagnosticTaskReceipt) {
    return this.serial(() => this.coordinator.complete(receipt));
  }
  fail(receipt: DiagnosticTaskReceipt, error: string, retryable: boolean) {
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
