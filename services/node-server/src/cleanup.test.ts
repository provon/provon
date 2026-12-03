import { describe, expect, it, vi } from 'vitest';
import { runCleanupTasks, settleWithin } from './cleanup.js';

describe('runCleanupTasks', () => {
  it('runs every cleanup and aggregates synchronous and asynchronous failures', async () => {
    const completed = vi.fn();
    const syncError = new Error('sync close failed');
    const asyncError = new Error('async close failed');

    const result = runCleanupTasks(
      [
        () => {
          throw syncError;
        },
        async () => {
          throw asyncError;
        },
        async () => {
          completed();
        },
      ],
      'cleanup failed',
    );

    await expect(result).rejects.toMatchObject({
      message: 'cleanup failed',
      errors: [syncError, asyncError],
    });
    expect(completed).toHaveBeenCalledOnce();
  });

  it('preserves a single cleanup error', async () => {
    const error = new Error('close failed');

    await expect(runCleanupTasks([() => Promise.reject(error)], 'cleanup failed')).rejects.toBe(
      error,
    );
  });
});

describe('settleWithin', () => {
  it('waits for a settling task and clears its deadline timer', async () => {
    const clearTimeout = vi.fn(global.clearTimeout);
    const timers = { setTimeout: global.setTimeout, clearTimeout };
    let completed = false;

    await settleWithin(
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        completed = true;
      },
      100,
      timers,
    );

    expect(completed).toBe(true);
    expect(clearTimeout).toHaveBeenCalledTimes(1);
  });

  it('propagates an immediate stop rejection into the caller aggregation', async () => {
    const stopError = new Error('loop stop failed');

    await expect(
      settleWithin(async () => {
        throw stopError;
      }, 100),
    ).rejects.toBe(stopError);
  });

  it('rejects with a timeout error when a hung task exceeds the grace budget', async () => {
    const hung = vi.fn(() => new Promise<void>(() => undefined));

    await expect(settleWithin(hung, 5)).rejects.toThrow(/grace period/);
    expect(hung).toHaveBeenCalledTimes(1);
  });

  it('attaches a rejection handler to an abandoned task so late failures are unhandled-rejection free', async () => {
    let rejectHung!: (error: Error) => void;
    const hung = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectHung = reject;
        }),
    );

    await expect(settleWithin(hung, 5)).rejects.toThrow(/grace period/);
    // Rejecting after the deadline must not surface as an unhandled rejection.
    rejectHung(new Error('late stop failure'));
    await new Promise((resolve) => setImmediate(resolve));
  });
});
