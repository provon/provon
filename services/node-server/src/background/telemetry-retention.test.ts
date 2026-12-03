import { describe, expect, it, vi } from 'vitest';
import type { TelemetryQueryExecutor } from '@provon/telemetry-store/sql/query-executor';
import { createDuckDBDataRetentionRunner } from './telemetry-retention.js';

const retentionTargets = vi.hoisted(() => ({
  projects: [
    { projectId: 'p1', organizationId: 'o1', retentionDays: 7, cutoffMs: 1_000 },
  ] as unknown[],
}));

vi.mock('@provon/meta-store/observability/project-retention-store', () => ({
  listProjectRetentionTargets: async () => retentionTargets.projects,
}));

interface RecordingExecutor {
  readonly executor: TelemetryQueryExecutor;
  /**
   * Signals seen on retention deletes only. Schema DDL runs once per executor
   * outside the timed section and legitimately carries no signal, so asserting
   * over every statement would test setup rather than the timeout.
   */
  readonly deleteSignals: (AbortSignal | undefined)[];
}

function recordingExecutor(): RecordingExecutor {
  const deleteSignals: (AbortSignal | undefined)[] = [];
  const executor: TelemetryQueryExecutor = {
    async execute(query, options) {
      if (!/^\s*CREATE\b/i.test(query.sql)) deleteSignals.push(options?.signal);
      return { rows: [] };
    },
    transaction<T>(fn: (tx: TelemetryQueryExecutor) => Promise<T>): Promise<T> {
      return fn(executor);
    },
  };
  return { executor, deleteSignals };
}

describe('DuckDB data retention runner', () => {
  it('applies the configured delete timeout to retention deletes', async () => {
    const { executor, deleteSignals } = recordingExecutor();
    const runner = createDuckDBDataRetentionRunner({} as never, {
      target: { localPath: ':memory:', executor },
      intervalMs: 0,
      deleteTimeoutMs: 5_000,
      nowMs: 1,
    });

    await runner.runOnce();

    expect(deleteSignals.length).toBeGreaterThan(0);
    expect(deleteSignals.every((signal) => signal !== undefined)).toBe(true);
  });

  it('leaves deletes unaborted when no delete timeout is configured', async () => {
    const { executor, deleteSignals } = recordingExecutor();
    const runner = createDuckDBDataRetentionRunner({} as never, {
      target: { localPath: ':memory:', executor },
      intervalMs: 0,
      nowMs: 1,
    });

    await runner.runOnce();

    expect(deleteSignals.length).toBeGreaterThan(0);
    expect(deleteSignals.every((signal) => signal === undefined)).toBe(true);
  });

  it('reports the projects it processed', async () => {
    const { executor } = recordingExecutor();
    const runner = createDuckDBDataRetentionRunner({} as never, {
      target: { localPath: ':memory:', executor },
      intervalMs: 0,
      nowMs: 1,
    });

    const result = await runner.runOnce();

    expect(result.projectsProcessed).toBe(1);
  });
});
