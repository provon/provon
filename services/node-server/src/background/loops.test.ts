import { afterEach, describe, expect, it, vi } from 'vitest';
import { startIngestCleanupLoop, startTraceSummaryMaterializationLoop } from './telemetry.js';
import type { IngestQueue } from '@provon/observability/ingest/queue';
import type {
  TraceSummaryMaterializationJob,
  TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';
import type { TraceStore } from '@provon/observability/trace/store';
import type { BackgroundRuntimeConfig, ServerConfig } from '../config/environment.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Node telemetry summary materialization settled analysis', () => {
  it('runs memory extraction after trace summaries refresh', async () => {
    const queue = new StaticSummaryQueue([
      summaryJob(['trace_1']),
      summaryJob(['trace_1', 'trace_2']),
    ]);
    const materializeSummariesForTraceIds = vi.fn(async () => undefined);
    const recordTraces = vi.fn(async () => undefined);

    const loop = startTraceSummaryMaterializationLoop(
      {
        traceStore: { materializeSummariesForTraceIds } as unknown as TraceStore,
        traceSummaryMaterializationQueue: queue,
        memoryExtractionRecorder: { recordTraces },
      },
      traceSummaryMaterializationConfig(),
    );
    await loop?.stop();

    expect(materializeSummariesForTraceIds).toHaveBeenCalledWith('project_1', [
      'trace_1',
      'trace_2',
    ]);
    expect(recordTraces).toHaveBeenCalledWith('project_1', ['trace_1', 'trace_2']);
    expect(queue.acked.flatMap((job) => job.traceIds)).toEqual(['trace_1', 'trace_1', 'trace_2']);
  });

  it('keeps summary jobs acked when memory extraction fails (isolated)', async () => {
    const queue = new StaticSummaryQueue([summaryJob(['trace_1'])]);
    const materializeSummariesForTraceIds = vi.fn(async () => undefined);
    const recordTraces = vi.fn(async () => {
      throw new Error('memory backend unavailable');
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const loop = startTraceSummaryMaterializationLoop(
      {
        traceStore: { materializeSummariesForTraceIds } as unknown as TraceStore,
        traceSummaryMaterializationQueue: queue,
        memoryExtractionRecorder: { recordTraces },
      },
      traceSummaryMaterializationConfig(),
    );
    await loop?.stop();

    expect(queue.acked.flatMap((job) => job.traceIds)).toEqual(['trace_1']);
    expect(errorSpy).toHaveBeenCalled();
  });
});

describe('Node ingest cleanup direct queue', () => {
  it('does not start without a cleanup-capable queue', () => {
    const config = {
      otlp: { cleanupIntervalMs: 1_000, cleanupOlderThanMs: 60_000 },
    } as ServerConfig;
    expect(startIngestCleanupLoop(undefined, config)).toBeNull();
    expect(startIngestCleanupLoop({} as IngestQueue, config)).toBeNull();
  });

  it('keeps the original queue receiver when cleaning completed jobs', async () => {
    vi.useFakeTimers();
    const cleanupCompleted = vi.fn(async function (this: unknown) {
      expect(this).toBe(queue);
      return 1;
    });
    const queue = { cleanupCompleted } as unknown as IngestQueue;
    const config = {
      otlp: { cleanupIntervalMs: 1_000, cleanupOlderThanMs: 60_000 },
    } as ServerConfig;
    const loop = startIngestCleanupLoop(queue, config);
    try {
      expect(loop).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(cleanupCompleted).toHaveBeenCalledOnce();
      expect(cleanupCompleted).toHaveBeenCalledWith({ olderThanMs: 60_000 });
    } finally {
      await loop?.stop();
    }
  });
});

function traceSummaryMaterializationConfig(
  overrides: Partial<BackgroundRuntimeConfig['traceSummaryMaterialization']> = {},
): BackgroundRuntimeConfig['traceSummaryMaterialization'] {
  return {
    intervalMs: 5_000,
    batchSize: 1_000,
    lockMs: 60_000,
    workflowRunsPerTraceEvent: 100,
    ...overrides,
  };
}

class StaticSummaryQueue implements TraceSummaryMaterializationQueue {
  readonly acked: TraceSummaryMaterializationJob[] = [];
  readonly nacked: Array<{ job: TraceSummaryMaterializationJob; error: string }> = [];
  private claimed = false;

  constructor(private readonly jobs: TraceSummaryMaterializationJob[]) {}

  async requestTraceSummaryMaterialization(): Promise<void> {}

  async claim(): Promise<TraceSummaryMaterializationJob[]> {
    if (this.claimed) return [];
    this.claimed = true;
    return this.jobs;
  }

  async ack(jobs: readonly TraceSummaryMaterializationJob[]): Promise<void> {
    this.acked.push(...jobs);
  }

  async nack(
    jobs: readonly TraceSummaryMaterializationJob[],
    options: { error: string },
  ): Promise<void> {
    for (const job of jobs) this.nacked.push({ job, error: options.error });
  }
}

function summaryJob(traceIds: readonly string[]): TraceSummaryMaterializationJob {
  return {
    projectId: 'project_1',
    traceIds,
    receipt: traceIds.join(','),
    attempts: 1,
    maxAttempts: 5,
  };
}
