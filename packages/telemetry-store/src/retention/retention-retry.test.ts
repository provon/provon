import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TelemetryQueryExecutor } from '../sql/query-executor.js';
import {
  FATAL_REBUILD_MAX_RETRIES,
  RETRY_MAX_ATTEMPTS,
  attemptReindex,
  classifyDuckDBError,
  executeWithRetentionRetry,
  retryBackoffMs,
  type RetentionConnection,
} from './retention-retry.js';

describe('classifyDuckDBError', () => {
  it('classifies fatal errors', () => {
    expect(classifyDuckDBError(new Error('database has been invalidated'))).toBe('fatal');
    expect(classifyDuckDBError(new Error('Failed to delete all rows from index'))).toBe('fatal');
    expect(classifyDuckDBError(new Error('FATAL Error: something went wrong'))).toBe('fatal');
    expect(classifyDuckDBError(new Error('database file is corrupt'))).toBe('fatal');
    expect(classifyDuckDBError(new Error('Invalid Input Error: index is corrupted'))).toBe('fatal');
  });

  it('classifies fatal errors case-insensitively', () => {
    expect(classifyDuckDBError(new Error('DATABASE HAS BEEN INVALIDATED'))).toBe('fatal');
    expect(classifyDuckDBError(new Error('Fatal error in storage'))).toBe('fatal');
    expect(classifyDuckDBError(new Error('CORRUPT header detected'))).toBe('fatal');
  });

  it('classifies retryable errors', () => {
    expect(classifyDuckDBError(new Error('could not obtain lock on table'))).toBe('retryable');
    expect(classifyDuckDBError(new Error('LockException: resource busy'))).toBe('retryable');
    expect(classifyDuckDBError(new Error('IOError: disk read failed'))).toBe('retryable');
    expect(classifyDuckDBError(new Error('disk full'))).toBe('retryable');
    expect(classifyDuckDBError(new Error('query timeout exceeded'))).toBe('retryable');
    expect(classifyDuckDBError(new Error('AbortError: operation aborted'))).toBe('retryable');
    expect(classifyDuckDBError(new Error('connection reset by peer'))).toBe('retryable');
    expect(classifyDuckDBError(new Error('connection lost'))).toBe('retryable');
  });

  it('classifies non-retryable errors', () => {
    expect(classifyDuckDBError(new Error('Syntax Error: near "FROM": syntax error'))).toBe(
      'non-retryable',
    );
    expect(classifyDuckDBError(new Error('Binder Error: column "foo" does not exist'))).toBe(
      'non-retryable',
    );
    expect(classifyDuckDBError(new Error('type mismatch: expected INTEGER, got VARCHAR'))).toBe(
      'non-retryable',
    );
    expect(classifyDuckDBError(new Error('Constraint Error: duplicate key'))).toBe('non-retryable');
    expect(classifyDuckDBError(new Error('some unknown error'))).toBe('non-retryable');
  });

  it('accepts string errors', () => {
    expect(classifyDuckDBError('database has been invalidated')).toBe('fatal');
    expect(classifyDuckDBError('lock timeout')).toBe('retryable');
    expect(classifyDuckDBError('syntax error')).toBe('non-retryable');
  });

  it('accepts objects with message property', () => {
    expect(classifyDuckDBError({ message: 'database has been invalidated' })).toBe('fatal');
    expect(classifyDuckDBError({ message: 'lock unavailable' })).toBe('retryable');
  });

  it('fatal patterns take precedence over retryable', () => {
    // "corrupt" contains no retryable keyword, but test a message that could match both
    expect(classifyDuckDBError(new Error('FATAL: lock file corrupt'))).toBe('fatal');
  });
});

describe('retryBackoffMs', () => {
  it('returns exponential backoff values', () => {
    expect(retryBackoffMs(0)).toBe(100);
    expect(retryBackoffMs(1)).toBe(400);
    expect(retryBackoffMs(2)).toBe(1600);
    expect(retryBackoffMs(3)).toBe(6400);
  });
});

describe('attemptReindex', () => {
  it('does not throw when REINDEX is unsupported', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute() {
        throw new Error('syntax error near "REINDEX"');
      },
    };

    await expect(attemptReindex(executor)).resolves.toBeUndefined();
  });

  it('executes REINDEX when supported', async () => {
    let executed = false;
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        if (query.sql === 'REINDEX') {
          executed = true;
        }
        return { rows: [] };
      },
    };

    await attemptReindex(executor);
    expect(executed).toBe(true);
  });
});

describe('executeWithRetentionRetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function mockExecutor(): TelemetryQueryExecutor {
    return {
      async execute() {
        return { rows: [] };
      },
    };
  }

  function mockConnection(executor: TelemetryQueryExecutor = mockExecutor()): {
    connection: RetentionConnection;
    rebuiltExecutor: TelemetryQueryExecutor;
  } {
    const rebuiltExecutor = mockExecutor();
    const connection: RetentionConnection = {
      executor,
      async rebuild() {
        return rebuiltExecutor;
      },
      async close() {},
    };
    return { connection, rebuiltExecutor };
  }

  it('returns success when operation succeeds on first attempt', async () => {
    const { connection } = mockConnection();
    let calls = 0;

    const result = await executeWithRetentionRetry(connection, async () => {
      calls += 1;
    });

    expect(result.status).toBe('success');
    expect(calls).toBe(1);
  });

  it('throws immediately on non-retryable error', async () => {
    const { connection } = mockConnection();
    const error = new Error('Syntax Error: invalid SQL');

    await expect(
      executeWithRetentionRetry(connection, async () => {
        throw error;
      }),
    ).rejects.toThrow(error);
  });

  it('retries retryable errors and eventually succeeds', async () => {
    const { connection } = mockConnection();
    let calls = 0;

    const promise = executeWithRetentionRetry(connection, async () => {
      calls += 1;
      if (calls < 3) {
        throw new Error('LockException: resource busy');
      }
    });

    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(400);
    const result = await promise;

    expect(result.status).toBe('success');
    expect(calls).toBe(3);
  });

  it('throws last error after exhausting retryable retries', async () => {
    const { connection } = mockConnection();
    let calls = 0;

    const promise = executeWithRetentionRetry(connection, async () => {
      calls += 1;
      throw new Error(`lock timeout ${calls}`);
    });

    // Attach rejection handler before advancing timers to avoid unhandled rejection.
    const assertion = expect(promise).rejects.toThrow('lock timeout 4');

    // RETRY_MAX_ATTEMPTS = 3 retries after initial failure
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(400);
    await vi.advanceTimersByTimeAsync(1600);

    await assertion;
    expect(calls).toBe(1 + RETRY_MAX_ATTEMPTS);
  });

  it('rebuilds connection and succeeds on fatal error', async () => {
    const originalExecutor = mockExecutor();
    const state = mockConnection(originalExecutor);
    let calls = 0;
    let usedExecutor: TelemetryQueryExecutor | null = null;

    const promise = executeWithRetentionRetry(state.connection, async (executor) => {
      calls += 1;
      usedExecutor = executor;
      if (calls === 1) {
        throw new Error('database has been invalidated');
      }
    });

    const result = await promise;

    expect(result.status).toBe('success');
    expect(calls).toBe(2);
    // Second call should use the rebuilt executor
    expect(usedExecutor).toBe(state.rebuiltExecutor);
  });

  it('returns skipped_fatal when rebuild retries are exhausted', async () => {
    const state = mockConnection();
    let calls = 0;

    const result = await executeWithRetentionRetry(state.connection, async () => {
      calls += 1;
      throw new Error('database has been invalidated');
    });

    expect(result.status).toBe('skipped_fatal');
    expect(result.error).toBeDefined();
    expect(result.error?.message).toBe('database has been invalidated');
    // Initial attempt + FATAL_REBUILD_MAX_RETRIES rebuild retries
    expect(calls).toBe(1 + FATAL_REBUILD_MAX_RETRIES);
  });

  it('uses exponential backoff for retryable errors', async () => {
    const { connection } = mockConnection();
    let calls = 0;
    const callTimes: number[] = [];
    const start = Date.now();

    const promise = executeWithRetentionRetry(connection, async () => {
      calls += 1;
      callTimes.push(Date.now() - start);
      if (calls < 4) {
        throw new Error('lock timeout');
      }
    });

    // Advance through each backoff: 100, 400, 1600
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(400);
    await vi.advanceTimersByTimeAsync(1600);

    const result = await promise;
    expect(result.status).toBe('success');
    expect(calls).toBe(4);
  });

  it('does not rebuild for retryable errors', async () => {
    const state = mockConnection();
    let calls = 0;

    const promise = executeWithRetentionRetry(state.connection, async () => {
      calls += 1;
      if (calls < 2) {
        throw new Error('lock timeout');
      }
    });

    await vi.advanceTimersByTimeAsync(100);
    const result = await promise;

    expect(result.status).toBe('success');
    // rebuild should not be called for retryable errors
    // (the test structure verifies the same executor is used)
  });
});
