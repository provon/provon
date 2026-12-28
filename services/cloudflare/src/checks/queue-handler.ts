import { isCheckTask } from '@provon/api/checks/tasks';
import {
  checkTaskLogContext,
  executeCheckTask,
  shouldRetryCheckTaskError,
  type CheckTaskHandlers,
} from '@provon/api/checks/task-handler';
import {
  CHECK_TASK_LOCK_MS,
  type CloudflareConversationCheckTasks,
} from '../platform/check-tasks.js';

export interface ChecksQueueRuntime extends CheckTaskHandlers {
  tasks: Pick<CloudflareConversationCheckTasks, 'claim' | 'renew' | 'complete' | 'fail'>;
}

/**
 * Messages in one batch belong to independent conversation scopes. Process
 * them with bounded concurrency so one slow model review cannot hold up every
 * other ack; the DO claim keeps duplicate deliveries of the same scope safe.
 * Matches the consumer's `max_concurrency` in wrangler configuration.
 */
const MESSAGE_PROCESSING_CONCURRENCY = 5;

export async function handleChecksQueue(
  batch: MessageBatch<unknown>,
  runtime: ChecksQueueRuntime,
): Promise<void> {
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < batch.messages.length) {
      const index = nextIndex;
      nextIndex += 1;
      await processCheckMessage(batch.messages[index]!, runtime, batch.queue);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(MESSAGE_PROCESSING_CONCURRENCY, batch.messages.length) }, () =>
      worker(),
    ),
  );
}

async function processCheckMessage(
  message: Message<unknown>,
  runtime: ChecksQueueRuntime,
  queueName: string,
): Promise<void> {
  if (!isCheckTask(message.body)) {
    console.error('[checks] invalid queue message', {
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
      await executeCheckTask(claim.job, runtime, claim.attempts);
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
    console.error('[checks] execution failed', {
      jobId: claim.job.id,
      kind: claim.job.kind,
      projectId: claim.job.projectId,
      ...checkTaskLogContext(claim.job),
      error,
    });
    const result = await runtime.tasks.fail(
      claim.receipt,
      error,
      shouldRetryCheckTaskError(executionError),
    );
    if (result.retrying) message.retry({ delaySeconds: result.delaySeconds });
    else message.ack();
  } catch (error) {
    // RPC/settlement errors are transport failures, not check execution failures.
    console.error('[checks] coordination failed', { error: errorMessage(error) });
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
            if (!held) console.error('[checks] task lease lost');
            schedule();
          });
      },
      Math.floor(CHECK_TASK_LOCK_MS / 3),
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
