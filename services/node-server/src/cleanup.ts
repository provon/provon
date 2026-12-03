export type CleanupTask = () => void | Promise<void>;

export async function runCleanupTasks(
  tasks: readonly CleanupTask[],
  aggregateMessage: string,
): Promise<void> {
  const results = await Promise.allSettled(
    tasks.map((task) => Promise.resolve().then(() => task())),
  );
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : [],
  );

  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, aggregateMessage);
}

/**
 * Waits for one stop/close task but never blocks cleanup ordering past the
 * grace budget.
 *
 * A task that rejects before the deadline propagates its error so the existing
 * cleanup aggregation still reports real failures. A task still pending when
 * the deadline lapses throws a timeout error; the abandoned promise keeps a
 * rejection handler attached so a late failure cannot surface as an unhandled
 * rejection, but it must never be reported as a clean close.
 */
export async function settleWithin(
  task: () => Promise<void>,
  timeoutMs: number,
  timers: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout'> = globalThis,
): Promise<void> {
  let timer: ReturnType<typeof timers.setTimeout> | undefined;
  let timedOut = false;
  const completion = Promise.resolve().then(() => task());
  const timeout = new Promise<void>((resolve) => {
    timer = timers.setTimeout(() => {
      timedOut = true;
      resolve();
    }, timeoutMs);
  });

  try {
    await Promise.race([completion.catch(() => undefined), timeout]);
  } finally {
    if (timer !== undefined) timers.clearTimeout(timer);
  }

  if (timedOut) {
    completion.catch(() => undefined);
    throw new Error(`Cleanup task did not settle within ${timeoutMs}ms grace period`);
  }
  await completion;
}
