import type {
  CheckTask,
  CheckDispatchOutcome,
  CheckTaskDispatcher,
  CheckTaskProgress,
} from '@provon/api/checks/tasks';
import type { CheckTaskClaim, CheckTaskReceipt } from '@provon/api/checks/task-state';

/** Cross-Worker RPC shapes do not import the owning Worker's implementation. */
export interface ChecksCoordinatorStub {
  schedule(job: CheckTask): Promise<CheckDispatchOutcome>;
  status(revision: string): Promise<CheckTaskProgress | null>;
  claim(revision: string): Promise<CheckTaskClaim>;
  renew(receipt: CheckTaskReceipt): Promise<boolean>;
  complete(receipt: CheckTaskReceipt): Promise<void>;
  fail(
    receipt: CheckTaskReceipt,
    error: string,
    retryable: boolean,
  ): Promise<{ retrying: boolean; delaySeconds: number }>;
}

export interface ChecksCoordinatorNamespace {
  getByName(name: string): ChecksCoordinatorStub;
}

export const CHECK_TASK_LOCK_MS = 5 * 60 * 1_000;

export class CloudflareConversationCheckTasks implements CheckTaskDispatcher {
  constructor(private readonly namespace: ChecksCoordinatorNamespace) {}

  dispatch(job: CheckTask): Promise<CheckDispatchOutcome> {
    return this.namespace.getByName(job.scopeKey).schedule(job);
  }
  status(scopeKey: string, revision: string): Promise<CheckTaskProgress | null> {
    return this.namespace.getByName(scopeKey).status(revision);
  }
  claim(job: CheckTask): Promise<CheckTaskClaim> {
    return this.namespace.getByName(job.scopeKey).claim(job.revision);
  }
  renew(receipt: CheckTaskReceipt): Promise<boolean> {
    return this.namespace.getByName(receipt.scopeKey).renew(receipt);
  }
  complete(receipt: CheckTaskReceipt): Promise<void> {
    return this.namespace.getByName(receipt.scopeKey).complete(receipt);
  }
  fail(receipt: CheckTaskReceipt, error: string, retryable: boolean) {
    return this.namespace.getByName(receipt.scopeKey).fail(receipt, error, retryable);
  }
}
