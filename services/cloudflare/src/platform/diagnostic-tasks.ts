import type {
  DiagnosticTask,
  DiagnosticDispatchOutcome,
  DiagnosticTaskDispatcher,
  DiagnosticTaskProgress,
} from '@provon/api/diagnostics/tasks';
import type {
  DiagnosticTaskClaim,
  DiagnosticTaskReceipt,
} from '@provon/api/diagnostics/task-state';

/** Cross-Worker RPC shapes do not import the owning Worker's implementation. */
export interface DiagnosticsCoordinatorStub {
  schedule(job: DiagnosticTask): Promise<DiagnosticDispatchOutcome>;
  status(revision: string): Promise<DiagnosticTaskProgress | null>;
  claim(revision: string): Promise<DiagnosticTaskClaim>;
  renew(receipt: DiagnosticTaskReceipt): Promise<boolean>;
  complete(receipt: DiagnosticTaskReceipt): Promise<void>;
  fail(
    receipt: DiagnosticTaskReceipt,
    error: string,
    retryable: boolean,
  ): Promise<{ retrying: boolean; delaySeconds: number }>;
}

export interface DiagnosticsCoordinatorNamespace {
  getByName(name: string): DiagnosticsCoordinatorStub;
}

export const DIAGNOSTIC_TASK_LOCK_MS = 5 * 60 * 1_000;

export class CloudflareConversationDiagnosticTasks implements DiagnosticTaskDispatcher {
  constructor(private readonly namespace: DiagnosticsCoordinatorNamespace) {}

  dispatch(job: DiagnosticTask): Promise<DiagnosticDispatchOutcome> {
    return this.namespace.getByName(job.scopeKey).schedule(job);
  }
  status(scopeKey: string, revision: string): Promise<DiagnosticTaskProgress | null> {
    return this.namespace.getByName(scopeKey).status(revision);
  }
  claim(job: DiagnosticTask): Promise<DiagnosticTaskClaim> {
    return this.namespace.getByName(job.scopeKey).claim(job.revision);
  }
  renew(receipt: DiagnosticTaskReceipt): Promise<boolean> {
    return this.namespace.getByName(receipt.scopeKey).renew(receipt);
  }
  complete(receipt: DiagnosticTaskReceipt): Promise<void> {
    return this.namespace.getByName(receipt.scopeKey).complete(receipt);
  }
  fail(receipt: DiagnosticTaskReceipt, error: string, retryable: boolean) {
    return this.namespace.getByName(receipt.scopeKey).fail(receipt, error, retryable);
  }
}
