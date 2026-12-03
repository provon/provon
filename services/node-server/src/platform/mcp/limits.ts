/**
 * Concurrency and rate-limiting primitives for the outbound Federation pool.
 *
 * These are in-process, per-Node gates. They are deliberately deterministic and
 * testable: a fixed window and a counting semaphore. Distributed / per-principal
 * metering is a P3 concern; upstream 429s are still surfaced independently.
 */

/** Raised when an acquire wait exceeds its queue timeout. */
export class ConcurrencySlotTimeoutError extends Error {
  constructor(readonly waitedMs: number) {
    super(`timed out after ${waitedMs}ms waiting for an MCP connection slot`);
    this.name = 'ConcurrencySlotTimeoutError';
  }
}

interface Waiter {
  grant(): void;
  fail(error: Error): void;
}

/** Promise-based counting semaphore bounding in-flight work per server. */
export class ConcurrencyLimiter {
  private available: number;
  private readonly waiters: Waiter[] = [];

  constructor(private readonly maxConcurrent: number) {
    if (!Number.isFinite(maxConcurrent) || maxConcurrent < 1) {
      throw new Error('ConcurrencyLimiter requires maxConcurrent >= 1');
    }
    this.available = maxConcurrent;
  }

  get queued(): number {
    return this.waiters.length;
  }

  /**
   * Acquire a slot; returns a release callback to call when work finishes.
   * When `queueTimeoutMs` elapses before a slot frees, the waiter is removed
   * and the promise rejects instead of queuing behind a stalled upstream.
   */
  async acquire(queueTimeoutMs?: number): Promise<() => void> {
    if (this.available > 0) {
      this.available -= 1;
      return () => this.release();
    }
    return new Promise<() => void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter: Waiter = {
        grant: () => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          this.available -= 1;
          resolve(() => this.release());
        },
        fail: (error: Error) => {
          if (settled) return;
          settled = true;
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(error);
        },
      };
      if (queueTimeoutMs !== undefined && Number.isFinite(queueTimeoutMs)) {
        timer = setTimeout(
          () => waiter.fail(new ConcurrencySlotTimeoutError(queueTimeoutMs)),
          queueTimeoutMs,
        );
        timer.unref?.();
      }
      this.waiters.push(waiter);
    });
  }

  private release(): void {
    this.available += 1;
    this.waiters.shift()?.grant();
  }
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

/**
 * Fixed-window RPM limiter keyed by an arbitrary string (typically
 * `${serverId}:${toolName}`). Not cluster-distributed; it gates one Node.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly windowMs: number,
    private readonly limit: number,
  ) {}

  check(key: string, now: number): RateLimitResult {
    const existing = this.windows.get(key);
    if (!existing || now - existing.start >= this.windowMs) {
      this.windows.set(key, { start: now, count: 1 });
      return { allowed: true, retryAfterMs: 0 };
    }
    if (existing.count < this.limit) {
      existing.count += 1;
      return { allowed: true, retryAfterMs: 0 };
    }
    return {
      allowed: false,
      retryAfterMs: this.windowMs - (now - existing.start),
    };
  }

  /** Test hook: drop all windows. */
  reset(): void {
    this.windows.clear();
  }
}
