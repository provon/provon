import { describe, expect, it, vi } from 'vitest';
import { runLeasedJobBatch, type LeasedJobClaim, type LeasedJobQueue } from './leased-job-batch.js';

interface TestJob {
  id: string;
  createdAt?: number;
}

type TestClaim = LeasedJobClaim<TestJob>;

function queueWith(claims: TestClaim[]): LeasedJobQueue<TestJob, TestClaim> & {
  claim: ReturnType<typeof vi.fn>;
  renew: ReturnType<typeof vi.fn>;
  ack: ReturnType<typeof vi.fn>;
  nack: ReturnType<typeof vi.fn>;
} {
  return {
    claim: vi.fn().mockResolvedValue(claims),
    renew: vi.fn().mockResolvedValue(true),
    ack: vi.fn().mockResolvedValue(undefined),
    nack: vi.fn().mockResolvedValue(undefined),
  };
}

function claim(id: string): TestClaim {
  return { job: { id }, attempts: 1, maxAttempts: 3, receipt: id };
}

describe('runLeasedJobBatch', () => {
  it('emits normalized batch, queue age, success, and retry telemetry', async () => {
    const current: TestClaim = {
      job: { id: 'observed', createdAt: 40 },
      attempts: 1,
      maxAttempts: 3,
      receipt: 'observed',
    };
    const queue = queueWith([current]);
    const record = vi.fn();
    const times = [100, 125];

    await runLeasedJobBatch({
      queue,
      maxConcurrency: 2,
      lockMs: 1_000,
      signal: new AbortController().signal,
      workerName: 'test-worker',
      observer: { record },
      now: () => times.shift() ?? 125,
      handle: async () => undefined,
      errorMessage: String,
    });

    expect(record).toHaveBeenCalledWith({
      worker: 'test-worker',
      event: 'batch',
      claimed: 1,
      capacity: 2,
      saturation: 0.5,
    });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        worker: 'test-worker',
        event: 'job_started',
        queueAgeMs: 60,
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        worker: 'test-worker',
        event: 'job_succeeded',
        durationMs: 25,
      }),
    );
  });

  it('emits retry and dead-letter intent from the claim attempt', async () => {
    const current = claim('failed-observed');
    const queue = queueWith([current]);
    const record = vi.fn();

    await runLeasedJobBatch({
      queue,
      maxConcurrency: 1,
      lockMs: 1_000,
      signal: new AbortController().signal,
      workerName: 'test-worker',
      observer: { record },
      handle: async () => {
        throw new Error('boom');
      },
      errorMessage: (error) => (error as Error).message,
    });

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'job_failed',
        retrying: true,
        deadLettered: false,
        error: 'boom',
      }),
    );
  });

  it('claims only immediately executable capacity and acknowledges successes', async () => {
    const queue = queueWith([claim('a'), claim('b')]);
    const handled: string[] = [];

    const count = await runLeasedJobBatch({
      queue,
      maxConcurrency: 2,
      lockMs: 1_000,
      signal: new AbortController().signal,
      handle: async (current) => {
        handled.push(current.job.id);
      },
      errorMessage: String,
    });

    expect(count).toBe(2);
    expect(queue.claim).toHaveBeenCalledWith({ max: 2, lockMs: 1_000 });
    expect(handled.sort()).toEqual(['a', 'b']);
    expect(queue.ack).toHaveBeenCalledTimes(2);
    expect(queue.nack).not.toHaveBeenCalled();
  });

  it('nacks handler failures', async () => {
    const current = claim('failed');
    const queue = queueWith([current]);

    await runLeasedJobBatch({
      queue,
      maxConcurrency: 1,
      lockMs: 1_000,
      signal: new AbortController().signal,
      handle: async () => {
        throw new Error('boom');
      },
      errorMessage: (error) => (error as Error).message,
    });

    expect(queue.ack).not.toHaveBeenCalled();
    expect(queue.nack).toHaveBeenCalledWith(current, {
      error: 'boom',
      retryable: true,
    });
  });

  it('passes non-retryable failures through to queue settlement', async () => {
    const current = claim('invalid-config');
    const queue = queueWith([current]);

    await runLeasedJobBatch({
      queue,
      maxConcurrency: 1,
      lockMs: 1_000,
      signal: new AbortController().signal,
      handle: async () => {
        throw new Error('invalid config');
      },
      shouldRetry: () => false,
      errorMessage: (error) => (error as Error).message,
    });

    expect(queue.nack).toHaveBeenCalledWith(current, {
      error: 'invalid config',
      retryable: false,
    });
  });

  it('does not settle active work when shutdown aborts the handler', async () => {
    const current = claim('shutdown-active');
    const queue = queueWith([current]);
    const controller = new AbortController();
    let started!: () => void;
    const handling = new Promise<void>((resolve) => {
      started = resolve;
    });

    const run = runLeasedJobBatch({
      queue,
      maxConcurrency: 1,
      lockMs: 1_000,
      signal: controller.signal,
      handle: async (_claim, signal) => {
        started();
        await new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
      errorMessage: String,
    });
    await handling;
    controller.abort(new Error('shutdown'));
    await run;

    expect(queue.ack).not.toHaveBeenCalled();
    expect(queue.nack).not.toHaveBeenCalled();
  });

  it('does not start claims returned after shutdown begins', async () => {
    const current = claim('shutdown-race');
    const queue = queueWith([]);
    const controller = new AbortController();
    let releaseClaim!: (claims: TestClaim[]) => void;
    queue.claim.mockImplementation(
      () =>
        new Promise<TestClaim[]>((resolve) => {
          releaseClaim = resolve;
        }),
    );
    const handle = vi.fn().mockResolvedValue(undefined);

    const run = runLeasedJobBatch({
      queue,
      maxConcurrency: 1,
      lockMs: 1_000,
      signal: controller.signal,
      handle,
      errorMessage: String,
    });
    controller.abort(new Error('shutdown'));
    releaseClaim([current]);

    await expect(run).resolves.toBe(1);
    expect(handle).not.toHaveBeenCalled();
    expect(queue.ack).not.toHaveBeenCalled();
    expect(queue.nack).not.toHaveBeenCalled();
  });

  it('does not nack a successful handler when acknowledgement fails', async () => {
    const current = claim('ack-failed');
    const queue = queueWith([current]);
    const record = vi.fn();
    queue.ack.mockRejectedValue(new Error('ack unavailable'));

    await expect(
      runLeasedJobBatch({
        queue,
        maxConcurrency: 1,
        lockMs: 1_000,
        signal: new AbortController().signal,
        observer: { record },
        handle: async () => undefined,
        errorMessage: (error) => (error as Error).message,
      }),
    ).rejects.toThrow('ack unavailable');

    expect(queue.nack).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'settlement_failed', settlement: 'ack' }),
    );
  });

  it('waits for an in-flight renewal before acknowledging', async () => {
    vi.useFakeTimers();
    try {
      const current = claim('renew-race');
      const queue = queueWith([current]);
      let finishHandler!: () => void;
      let finishRenew!: (renewed: boolean) => void;
      const handlerBlocked = new Promise<void>((resolve) => {
        finishHandler = resolve;
      });
      queue.renew.mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            finishRenew = resolve;
          }),
      );

      const run = runLeasedJobBatch({
        queue,
        maxConcurrency: 1,
        lockMs: 90,
        signal: new AbortController().signal,
        handle: async () => handlerBlocked,
        errorMessage: String,
      });
      await vi.advanceTimersByTimeAsync(31);
      finishHandler();
      await Promise.resolve();
      expect(queue.ack).not.toHaveBeenCalled();
      finishRenew(true);
      await run;
      expect(queue.ack).toHaveBeenCalledWith(current);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renews active work and does not acknowledge after lease loss', async () => {
    vi.useFakeTimers();
    try {
      const current = claim('long');
      const queue = queueWith([current]);
      queue.renew.mockResolvedValue(false);
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const run = runLeasedJobBatch({
        queue,
        maxConcurrency: 1,
        lockMs: 90,
        signal: new AbortController().signal,
        handle: async (_claim, signal) => {
          await Promise.race([
            blocked,
            new Promise<void>((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            }),
          ]);
        },
        errorMessage: String,
      });

      await vi.advanceTimersByTimeAsync(31);
      release();
      await run;

      expect(queue.renew).toHaveBeenCalledWith(current, { lockMs: 90 });
      expect(queue.ack).not.toHaveBeenCalled();
      expect(queue.nack).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
