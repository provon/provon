import { endJobSpan, jobCreatedAt, type JobRuntimeObserver } from './job-telemetry.js';

export interface LeasedJobClaim<TJob> {
  readonly job: TJob;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly receipt: unknown;
}

export interface LeasedJobQueue<TJob, TClaim extends LeasedJobClaim<TJob>> {
  claim(input: { max: number; lockMs: number; nowMs?: number }): Promise<TClaim[]>;
  renew(claim: TClaim, input: { lockMs: number; nowMs?: number }): Promise<boolean>;
  ack(claim: TClaim): Promise<void>;
  nack(claim: TClaim, input: { error: string; nowMs?: number; retryable?: boolean }): Promise<void>;
}

export interface RunLeasedJobBatchInput<TJob, TClaim extends LeasedJobClaim<TJob>> {
  readonly queue: LeasedJobQueue<TJob, TClaim>;
  readonly maxConcurrency: number;
  readonly lockMs: number;
  readonly signal: AbortSignal;
  readonly handle: (claim: TClaim, signal: AbortSignal) => Promise<void>;
  readonly errorMessage: (error: unknown) => string;
  readonly workerName?: string;
  readonly observer?: JobRuntimeObserver;
  readonly now?: () => number;
  readonly onLeaseLost?: (claim: TClaim) => void;
  readonly shouldRetry?: (error: unknown, claim: TClaim) => boolean;
}

/**
 * Claims only the work that can run immediately, keeps every active lease alive,
 * and centralizes completion semantics for leased jobs.
 */
export async function runLeasedJobBatch<TJob, TClaim extends LeasedJobClaim<TJob>>(
  input: RunLeasedJobBatchInput<TJob, TClaim>,
): Promise<number> {
  if (input.signal.aborted || input.maxConcurrency <= 0) return 0;
  const claims = await input.queue.claim({ max: input.maxConcurrency, lockMs: input.lockMs });
  input.observer?.record({
    worker: input.workerName ?? 'leased-job',
    event: 'batch',
    claimed: claims.length,
    capacity: input.maxConcurrency,
    saturation: claims.length / input.maxConcurrency,
  });
  await Promise.all(claims.map((claim) => runClaim(input, claim)));
  return claims.length;
}

async function runClaim<TJob, TClaim extends LeasedJobClaim<TJob>>(
  input: RunLeasedJobBatchInput<TJob, TClaim>,
  claim: TClaim,
): Promise<void> {
  if (input.signal.aborted) return;
  const now = input.now ?? Date.now;
  const startedAt = now();
  const createdAt = jobCreatedAt(claim.job);
  const worker = input.workerName ?? 'leased-job';
  const queueAgeMs = createdAt === undefined ? undefined : Math.max(0, startedAt - createdAt);
  const span = input.observer?.startJob?.({
    worker,
    attempts: claim.attempts,
    maxAttempts: claim.maxAttempts,
    ...(queueAgeMs === undefined ? {} : { queueAgeMs }),
  });
  let spanEnded = false;
  const finishSpan = (error?: string) => {
    if (spanEnded) return;
    spanEnded = true;
    endJobSpan(span, error);
  };

  input.observer?.record({
    worker,
    event: 'job_started',
    attempts: claim.attempts,
    maxAttempts: claim.maxAttempts,
    ...(queueAgeMs === undefined ? {} : { queueAgeMs }),
  });

  const controller = new AbortController();
  const abortFromParent = () => controller.abort(input.signal.reason);
  input.signal.addEventListener('abort', abortFromParent, { once: true });

  let leaseLost = false;
  let renewTimer: ReturnType<typeof setTimeout> | null = null;
  let renewInFlight: Promise<void> | null = null;
  let renewalStopped = false;
  const renewEveryMs = Math.max(1, Math.floor(input.lockMs / 3));

  const loseLease = (error?: unknown) => {
    if (leaseLost) return;
    leaseLost = true;
    const message = error === undefined ? undefined : input.errorMessage(error);
    input.observer?.record({
      worker,
      event: 'lease_lost',
      attempts: claim.attempts,
      maxAttempts: claim.maxAttempts,
      durationMs: now() - startedAt,
      ...(message ? { error: message } : {}),
    });
    input.onLeaseLost?.(claim);
    controller.abort(error ?? new Error('Job lease was lost.'));
  };

  const scheduleRenewal = () => {
    if (renewalStopped || controller.signal.aborted) return;
    renewTimer = setTimeout(() => {
      renewTimer = null;
      renewInFlight = renewLease().finally(() => {
        renewInFlight = null;
      });
    }, renewEveryMs);
    renewTimer.unref?.();
  };

  const renewLease = async () => {
    try {
      const renewed = await input.queue.renew(claim, { lockMs: input.lockMs });
      if (!renewed) {
        loseLease();
        return;
      }
      input.observer?.record({
        worker,
        event: 'lease_renewed',
        attempts: claim.attempts,
        maxAttempts: claim.maxAttempts,
        durationMs: now() - startedAt,
      });
      scheduleRenewal();
    } catch (error) {
      loseLease(error);
    }
  };

  const stopRenewal = async () => {
    renewalStopped = true;
    if (renewTimer) {
      clearTimeout(renewTimer);
      renewTimer = null;
    }
    if (renewInFlight) await renewInFlight;
  };

  scheduleRenewal();
  let handlerError: unknown;
  try {
    const handle = () => input.handle(claim, controller.signal);
    await (input.observer?.runWithSpan ? input.observer.runWithSpan(span, handle) : handle());
  } catch (error) {
    handlerError = error;
  }

  try {
    await stopRenewal();
    if (leaseLost) {
      finishSpan('Job lease was lost.');
      return;
    }
    if (input.signal.aborted) {
      finishSpan('Job runner stopped before job settlement.');
      return;
    }

    if (handlerError === undefined) {
      try {
        await input.queue.ack(claim);
      } catch (error) {
        const message = input.errorMessage(error);
        input.observer?.record({
          worker,
          event: 'settlement_failed',
          settlement: 'ack',
          attempts: claim.attempts,
          maxAttempts: claim.maxAttempts,
          durationMs: now() - startedAt,
          error: message,
        });
        finishSpan(message);
        throw error;
      }
      input.observer?.record({
        worker,
        event: 'job_succeeded',
        attempts: claim.attempts,
        maxAttempts: claim.maxAttempts,
        durationMs: now() - startedAt,
      });
      finishSpan();
      return;
    }

    const message = input.errorMessage(handlerError);
    const retryable = input.shouldRetry?.(handlerError, claim) ?? true;
    try {
      await input.queue.nack(claim, {
        error: message,
        retryable,
      });
    } catch (error) {
      const settlementMessage = input.errorMessage(error);
      input.observer?.record({
        worker,
        event: 'settlement_failed',
        settlement: 'nack',
        attempts: claim.attempts,
        maxAttempts: claim.maxAttempts,
        durationMs: now() - startedAt,
        error: settlementMessage,
      });
      finishSpan(settlementMessage);
      throw error;
    }
    input.observer?.record({
      worker,
      event: 'job_failed',
      attempts: claim.attempts,
      maxAttempts: claim.maxAttempts,
      durationMs: now() - startedAt,
      retrying: retryable && claim.attempts < claim.maxAttempts,
      deadLettered: !retryable || claim.attempts >= claim.maxAttempts,
      error: message,
    });
    finishSpan(message);
  } finally {
    await stopRenewal();
    input.signal.removeEventListener('abort', abortFromParent);
  }
}
