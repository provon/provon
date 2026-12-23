import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateState } from './update-state.js';
import {
  DEFAULT_UPDATE_CHECK_INTERVAL_MS,
  resolveUpdateScheduleConfig,
  UpdateSchedule,
} from './update-schedule.js';

const cleanup: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function fixture(jitter = 0, random = () => 0.5) {
  const run = vi.fn(async (): Promise<UpdateState> => ({ phase: 'idle' }));
  const published: UpdateState[] = [];
  let current: UpdateState = { phase: 'idle' };
  let pending: Promise<UpdateState> | undefined;
  const coordinator = {
    async check(manual = false): Promise<UpdateState> {
      pending ??= Promise.resolve()
        .then(() => run())
        .then(
          (result) => {
            if (result.phase !== 'error' && result.phase !== 'available') current = result;
            return result;
          },
          (error: unknown) =>
            ({
              phase: 'error',
              failedOperation: 'check',
              message: error instanceof Error ? error.message : String(error),
            }) as UpdateState,
        )
        .finally(() => {
          pending = undefined;
        });
      const result = await pending;
      if (result.phase === 'error' && manual) {
        current = result;
        published.push(result);
      }
      if (result.phase === 'available') {
        current = result;
        if (manual) published.push(result);
      }
      return result;
    },
    get state(): UpdateState {
      return current;
    },
  };
  const schedule = new UpdateSchedule(
    coordinator,
    { intervalMs: 10_000, maxBackoffMs: 40_000, jitter },
    random,
  );
  cleanup.push(() => schedule.dispose());
  return { schedule, coordinator, run, published };
}

describe('update polling', () => {
  it('checks immediately, doubles failed delays up to the cap, and resets after success', async () => {
    const f = fixture();
    f.run.mockRejectedValue(new Error('offline'));
    await f.schedule.check();
    expect(f.run).toHaveBeenCalledTimes(1);
    for (const [delay, calls] of [
      [20_000, 2],
      [40_000, 3],
      [40_000, 4],
    ] as const) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      await f.schedule.check();
      expect(f.run).toHaveBeenCalledTimes(calls - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(f.run).toHaveBeenCalledTimes(calls);
    }
    expect(f.published).toEqual([]);
    f.run.mockResolvedValue({ phase: 'idle' });
    await f.schedule.check(true);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(f.run).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.run).toHaveBeenCalledTimes(6);
  });

  it.each([
    [0, 8_000, 32_000],
    [0.5, 10_000, 36_000],
    [0.9999, 12_000, 39_999],
  ])(
    'samples jitter %s without exceeding the final backoff cap',
    async (sample, healthyDelay, cappedDelay) => {
      const f = fixture(0.2, () => sample);
      await f.schedule.check();
      await vi.advanceTimersByTimeAsync(healthyDelay - 1);
      expect(f.run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(f.run).toHaveBeenCalledTimes(2);
      f.run.mockRejectedValue(new Error('offline'));
      await f.schedule.check(true);
      await f.schedule.check(true);
      await vi.advanceTimersByTimeAsync(cappedDelay - 1);
      expect(f.run).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(f.run).toHaveBeenCalledTimes(5);
    },
  );

  it('starts the delay at completion and joins a manual caller without hiding its failure', async () => {
    const f = fixture();
    const pending = Promise.withResolvers<UpdateState>();
    f.run.mockImplementationOnce(() => pending.promise);
    const automatic = f.schedule.check();
    const manual = f.schedule.check(true);
    try {
      await vi.advanceTimersByTimeAsync(100_000);
      expect(f.run).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      pending.reject(new Error('offline'));
      await Promise.all([automatic, manual]);
    }
    expect(f.coordinator.state).toMatchObject({ phase: 'error', failedOperation: 'check' });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(f.run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.run).toHaveBeenCalledTimes(2);
  });

  it('ignores wall-clock changes and lets forced automatic checks bypass the deadline silently', async () => {
    const f = fixture();
    await f.schedule.check();
    vi.setSystemTime(Date.now() + 86_400_000);
    await f.schedule.check();
    expect(f.run).toHaveBeenCalledOnce();
    f.run.mockRejectedValue(new Error('offline'));
    await f.schedule.check(false, true);
    expect(f.published).toEqual([]);
    vi.setSystemTime(Date.now() - 172_800_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.run).toHaveBeenCalledTimes(3);
  });

  it('clears its timer and does not rearm after a pending check settles during disposal', async () => {
    const f = fixture();
    await f.schedule.check();
    expect(vi.getTimerCount()).toBe(1);
    const pending = Promise.withResolvers<UpdateState>();
    const started = Promise.withResolvers<undefined>();
    f.run.mockImplementationOnce(() => {
      started.resolve(undefined);
      return pending.promise;
    });
    const checking = f.schedule.check(true);
    try {
      await started.promise;
      f.schedule.dispose();
      await expect(f.schedule.check(true)).rejects.toThrow(/disposed/);
    } finally {
      pending.resolve({ phase: 'idle' });
      await checking;
    }
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(f.run).toHaveBeenCalledTimes(2);
  });

  it('does not start queued network work after disposal', async () => {
    const f = fixture();
    const pending = f.schedule.check();
    f.schedule.dispose();
    await expect(pending).rejects.toThrow(/disposed/);
    expect(f.run).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('update polling configuration', () => {
  it('resolves defaults and supports an explicit interval longer than the default backoff cap', () => {
    expect(resolveUpdateScheduleConfig({})).toEqual({
      intervalMs: DEFAULT_UPDATE_CHECK_INTERVAL_MS,
      maxBackoffMs: 3_600_000,
      jitter: 0.2,
    });
    expect(
      resolveUpdateScheduleConfig({ PROVON_DESKTOP_UPDATE_CHECK_INTERVAL_MS: '7200000' }),
    ).toEqual({
      intervalMs: 7_200_000,
      maxBackoffMs: 7_200_000,
      jitter: 0.2,
    });
  });

  it.each([
    ['INTERVAL_MS', '0'],
    ['INTERVAL_MS', '1.5'],
    ['INTERVAL_MS', '2147483648'],
    ['INTERVAL_MS', ''],
    ['MAX_BACKOFF_MS', '1000'],
    ['MAX_BACKOFF_MS', 'Infinity'],
    ['JITTER', '-0.1'],
    ['JITTER', '1.1'],
    ['JITTER', 'NaN'],
    ['JITTER', ''],
  ])('rejects invalid %s=%s at configuration load', (suffix, value) => {
    expect(() =>
      resolveUpdateScheduleConfig({ [`PROVON_DESKTOP_UPDATE_CHECK_${suffix}`]: value }),
    ).toThrow();
  });
});
