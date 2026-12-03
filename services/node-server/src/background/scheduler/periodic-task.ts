export interface PeriodicTaskHandle {
  stop(): Promise<void>;
}

export interface PeriodicTaskLease {
  readonly coordinatorKey: string;
  readonly ownerId: string;
  readonly leaseMs: number;
  readonly scheduleEveryMs: number;
  acquire(input: {
    coordinatorKey: string;
    ownerId: string;
    leaseMs: number;
    scheduleEveryMs: number;
  }): Promise<boolean>;
  renew(input: { coordinatorKey: string; ownerId: string; leaseMs: number }): Promise<boolean>;
  release(input: { coordinatorKey: string; ownerId: string }): Promise<boolean>;
}

export interface PeriodicTaskObserver {
  record(event: {
    loop: string;
    event: 'tick_started' | 'tick_succeeded' | 'tick_failed' | 'lease_skipped' | 'lease_lost';
    durationMs?: number;
    error?: string;
  }): void;
}

export interface StartPeriodicTaskInput {
  intervalMs: number;
  runImmediately?: boolean;
  stopped?: () => boolean;
  onErrorLabel: string;
  onError?: (error: unknown) => void;
  tick: (stopped: () => boolean, signal: AbortSignal) => Promise<unknown>;
  /**
   * When it returns true for the tick result, the next tick is scheduled
   * immediately instead of waiting `intervalMs` — a full batch means a
   * known backlog, so idle waiting only adds latency. A safety cap forces one
   * normal interval wait after a bounded run of consecutive immediate ticks.
   */
  continueImmediately?: (result: unknown) => boolean;
  maxConsecutiveImmediateRuns?: number;
  lease?: PeriodicTaskLease;
  observer?: PeriodicTaskObserver;
  now?: () => number;
}

const DEFAULT_MAX_CONSECUTIVE_IMMEDIATE_RUNS = 100;

export function startPeriodicTask(input: StartPeriodicTaskInput): PeriodicTaskHandle {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let stopPromise: Promise<void> | null = null;
  let consecutiveImmediateRuns = 0;
  const maxConsecutiveImmediateRuns =
    input.maxConsecutiveImmediateRuns ?? DEFAULT_MAX_CONSECUTIVE_IMMEDIATE_RUNS;
  const rootController = new AbortController();
  const now = input.now ?? Date.now;

  const isStopped = () => stopped || input.stopped?.() === true;

  const scheduleNext = (result?: unknown) => {
    if (isStopped() || timer) return;
    const runImmediately =
      input.continueImmediately?.(result) === true &&
      consecutiveImmediateRuns < maxConsecutiveImmediateRuns;
    if (runImmediately) consecutiveImmediateRuns += 1;
    else consecutiveImmediateRuns = 0;
    timer = setTimeout(
      () => {
        timer = null;
        void runTick();
      },
      runImmediately ? 0 : input.intervalMs,
    );
    timer.unref?.();
  };

  const runTick = (): Promise<void> => {
    if (inFlight) return inFlight;
    if (isStopped()) return Promise.resolve();

    inFlight = runTickWithOptionalLease(input, rootController.signal, isStopped, now)
      .then((result) => {
        if (!isStopped()) scheduleNext(result);
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  if (input.runImmediately) void runTick();
  else scheduleNext();

  return {
    stop() {
      stopped = true;
      rootController.abort();
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      stopPromise ??= inFlight ?? Promise.resolve();
      return stopPromise;
    },
  };
}

async function runTickWithOptionalLease(
  input: StartPeriodicTaskInput,
  rootSignal: AbortSignal,
  isStopped: () => boolean,
  now: () => number,
): Promise<unknown> {
  const startedAt = now();
  const lease = input.lease;
  let leaseHeld = false;
  let leaseLost = false;
  let renewTimer: ReturnType<typeof setTimeout> | null = null;
  const tickController = new AbortController();
  const abortFromRoot = () => tickController.abort(rootSignal.reason);
  rootSignal.addEventListener('abort', abortFromRoot, { once: true });

  try {
    if (lease) {
      leaseHeld = await lease.acquire(lease);
      if (!leaseHeld) {
        input.observer?.record({ loop: input.onErrorLabel, event: 'lease_skipped' });
        return;
      }
      const renewEveryMs = Math.max(1, Math.floor(lease.leaseMs / 3));
      const renew = async () => {
        try {
          const renewed = await lease.renew(lease);
          if (!renewed) {
            leaseLost = true;
            input.observer?.record({ loop: input.onErrorLabel, event: 'lease_lost' });
            tickController.abort(new Error('Periodic task coordinator lease was lost.'));
            return;
          }
          scheduleRenew();
        } catch (error) {
          leaseLost = true;
          input.observer?.record({
            loop: input.onErrorLabel,
            event: 'lease_lost',
            error: errorMessage(error),
          });
          tickController.abort(error);
        }
      };
      const scheduleRenew = () => {
        if (tickController.signal.aborted) return;
        renewTimer = setTimeout(() => void renew(), renewEveryMs);
        renewTimer.unref?.();
      };
      scheduleRenew();
    }

    input.observer?.record({ loop: input.onErrorLabel, event: 'tick_started' });
    const result = await input.tick(isStopped, tickController.signal);
    if (!leaseLost) {
      input.observer?.record({
        loop: input.onErrorLabel,
        event: 'tick_succeeded',
        durationMs: now() - startedAt,
      });
    }
    return result;
  } catch (error) {
    input.observer?.record({
      loop: input.onErrorLabel,
      event: 'tick_failed',
      durationMs: now() - startedAt,
      error: errorMessage(error),
    });
    if (input.onError) input.onError(error);
    else console.error(input.onErrorLabel, error);
  } finally {
    if (renewTimer) clearTimeout(renewTimer);
    rootSignal.removeEventListener('abort', abortFromRoot);
    if (leaseHeld) {
      try {
        await lease!.release(lease!);
      } catch (error) {
        if (!isStopped()) console.error(`${input.onErrorLabel} lease release failed`, error);
      }
    }
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
