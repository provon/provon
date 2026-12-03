import { isDiagnosticTask } from '@provon/api/diagnostics/tasks';
import {
  diagnosticTaskLogContext,
  executeDiagnosticTask,
  shouldRetryDiagnosticTaskError,
  type DiagnosticTaskHandlers,
} from '@provon/api/diagnostics/task-handler';
import {
  DIAGNOSTIC_TASK_LOCK_MS,
  type CloudflareConversationDiagnosticTasks,
} from '../platform/diagnostic-tasks.js';

export interface DiagnosticsQueueRuntime extends DiagnosticTaskHandlers {
  tasks: Pick<CloudflareConversationDiagnosticTasks, 'claim' | 'renew' | 'complete' | 'fail'>;
}

/**
 * Messages in one batch belong to independent conversation scopes. Process
 * them with bounded concurrency so one slow model review cannot hold up every
 * other ack; the DO claim keeps duplicate deliveries of the same scope safe.
 * Matches the consumer's `max_concurrency` in wrangler configuration.
 */
const MESSAGE_PROCESSING_CONCURRENCY = 5;

export async function handleDiagnosticsQueue(
  batch: MessageBatch<unknown>,
  runtime: DiagnosticsQueueRuntime,
): Promise<void> {
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < batch.messages.length) {
      const index = nextIndex;
      nextIndex += 1;
      await processDiagnosticMessage(batch.messages[index]!, runtime, batch.queue);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(MESSAGE_PROCESSING_CONCURRENCY, batch.messages.length) }, () =>
      worker(),
    ),
  );
}

async function processDiagnosticMessage(
  message: Message<unknown>,
  runtime: DiagnosticsQueueRuntime,
  queueName: string,
): Promise<void> {
  if (!isDiagnosticTask(message.body)) {
    console.error('[diagnostics] invalid queue message', {
      queue: queueName,
      messageId: message.id,
    });
    message.ack();
    return;
  }
  try {
    const claim = await runtime.tasks.claim(message.body);
    if (claim.state !== 'claimed') {
      // DO owns deferred and busy work and has a recovery alarm armed.
      message.ack();
      return;
    }
    const stopRenewal = renewLease(() => runtime.tasks.renew(claim.receipt));
    let executionError: unknown;
    let failed = false;
    try {
      await executeDiagnosticTask(claim.job, runtime, claim.attempts);
    } catch (error) {
      failed = true;
      executionError = error;
    }
    const leaseHeld = await stopRenewal();
    if (!leaseHeld) {
      message.ack();
      return;
    }
    if (!failed) {
      await runtime.tasks.complete(claim.receipt);
      message.ack();
      return;
    }
    const error = errorMessage(executionError);
    console.error('[diagnostics] execution failed', {
      jobId: claim.job.id,
      kind: claim.job.kind,
      projectId: claim.job.projectId,
      ...diagnosticTaskLogContext(claim.job),
      error,
    });
    const result = await runtime.tasks.fail(
      claim.receipt,
      error,
      shouldRetryDiagnosticTaskError(executionError),
    );
    if (result.retrying) message.retry({ delaySeconds: result.delaySeconds });
    else message.ack();
  } catch (error) {
    // RPC/settlement errors are transport failures, not diagnostic execution failures.
    console.error('[diagnostics] coordination failed', { error: errorMessage(error) });
    message.retry({ delaySeconds: 60 });
  }
}

function renewLease(renew: () => Promise<boolean>): () => Promise<boolean> {
  let stopped = false;
  let held = true;
  let inFlight: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (stopped || !held) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        inFlight = renew()
          .then(
            (result) => {
              held = result;
            },
            () => {
              held = false;
            },
          )
          .then(() => {
            if (!held) console.error('[diagnostics] task lease lost');
            schedule();
          });
      },
      Math.floor(DIAGNOSTIC_TASK_LOCK_MS / 3),
    );
  };
  schedule();
  return async () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    await inFlight;
    return held;
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
