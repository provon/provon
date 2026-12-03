import { afterEach, describe, expect, it, vi } from 'vitest';
import { startPeriodicTask } from './periodic-task.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('startPeriodicTask', () => {
  it('waits for an in-flight tick before stop resolves', async () => {
    let finishTick!: () => void;
    const tick = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishTick = resolve;
        }),
    );

    const loop = startPeriodicTask({
      intervalMs: 1000,
      runImmediately: true,
      onErrorLabel: '[test-loop] tick failed',
      tick,
    });
    await Promise.resolve();

    let stopped = false;
    const stopPromise = loop.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();

    expect(tick).toHaveBeenCalledTimes(1);
    expect(stopped).toBe(false);

    finishTick();
    await stopPromise;

    expect(stopped).toBe(true);
  });

  it('aborts the current tick when stopped', async () => {
    let signal: AbortSignal | undefined;
    let finishTick!: () => void;

    const loop = startPeriodicTask({
      intervalMs: 1000,
      runImmediately: true,
      onErrorLabel: '[test-loop] tick failed',
      tick: (_stopped, abortSignal) => {
        signal = abortSignal;
        return new Promise<void>((resolve) => {
          finishTick = resolve;
        });
      },
    });
    await Promise.resolve();

    const stopPromise = loop.stop();

    expect(signal?.aborted).toBe(true);

    finishTick();
    await stopPromise;
  });

  it('skips a coordinated tick when another instance holds the lease', async () => {
    const tick = vi.fn().mockResolvedValue(undefined);
    const lease = {
      coordinatorKey: 'maintenance',
      ownerId: 'node-b',
      leaseMs: 300,
      scheduleEveryMs: 1000,
      acquire: vi.fn().mockResolvedValue(false),
      renew: vi.fn().mockResolvedValue(true),
      release: vi.fn().mockResolvedValue(true),
    };
    const loop = startPeriodicTask({
      intervalMs: 1000,
      runImmediately: true,
      onErrorLabel: '[test-loop] tick failed',
      lease,
      tick,
    });
    await vi.waitFor(() => expect(lease.acquire).toHaveBeenCalledTimes(1));
    await loop.stop();

    expect(tick).not.toHaveBeenCalled();
    expect(lease.release).not.toHaveBeenCalled();
  });

  it('aborts a coordinated tick when lease renewal is lost', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    let finishTick!: () => void;
    const lease = {
      coordinatorKey: 'maintenance',
      ownerId: 'node-a',
      leaseMs: 300,
      scheduleEveryMs: 1000,
      acquire: vi.fn().mockResolvedValue(true),
      renew: vi.fn().mockResolvedValue(false),
      release: vi.fn().mockResolvedValue(true),
    };
    const loop = startPeriodicTask({
      intervalMs: 1000,
      runImmediately: true,
      onErrorLabel: '[test-loop] tick failed',
      lease,
      tick: (_stopped, abortSignal) => {
        signal = abortSignal;
        return new Promise<void>((resolve) => {
          finishTick = resolve;
        });
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(100);

    expect(lease.renew).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
    finishTick();
    await loop.stop();
    expect(lease.release).toHaveBeenCalledTimes(1);
  });

  it('reruns immediately while continueImmediately reports a backlog, then waits one interval after the cap', async () => {
    vi.useFakeTimers();
    const tick = vi.fn().mockResolvedValue('full');
    const loop = startPeriodicTask({
      intervalMs: 1000,
      runImmediately: true,
      onErrorLabel: '[test-loop] tick failed',
      tick,
      continueImmediately: (result) => result === 'full',
      maxConsecutiveImmediateRuns: 2,
    });

    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(900);
    expect(tick).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(200);
    // The forced interval elapsed; the still-full result resumes the chain.
    expect(tick.mock.calls.length).toBeGreaterThan(3);

    await loop.stop();
  });

  it('waits the full interval when the tick result is not a full batch', async () => {
    vi.useFakeTimers();
    const tick = vi.fn().mockResolvedValue('empty');
    const loop = startPeriodicTask({
      intervalMs: 1000,
      runImmediately: true,
      onErrorLabel: '[test-loop] tick failed',
      tick,
      continueImmediately: (result) => result === 'full',
    });

    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(998);
    expect(tick).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(2);

    await loop.stop();
  });

  it('clears scheduled ticks and keeps stop idempotent', async () => {
    vi.useFakeTimers();
    const tick = vi.fn().mockResolvedValue(undefined);
    const loop = startPeriodicTask({
      intervalMs: 1000,
      onErrorLabel: '[test-loop] tick failed',
      tick,
    });

    await loop.stop();
    await loop.stop();
    await vi.advanceTimersByTimeAsync(1000);

    expect(tick).not.toHaveBeenCalled();
  });
});
