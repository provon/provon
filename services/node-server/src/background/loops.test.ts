import { afterEach, describe, expect, it, vi } from 'vitest';
import { startIngestCleanupLoop, startTraceSummaryMaterializationLoop } from './telemetry.js';
import { startDiagnosticsLoop, startFindingWorkItemSyncLoop } from './analysis.js';
import { createDiagnosticBackfillTask } from '@provon/api/diagnostics/tasks';
import type { IngestQueue } from '@provon/observability/ingest/queue';
import type { LibsqlDiagnosticsQueue } from '../platform/libsql/queues/diagnostics.js';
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

describe('Node telemetry summary materialization conversation analysis', () => {
  it('enqueues diagnostic rule runs after trace summaries refresh', async () => {
    const queue = new StaticSummaryQueue([
      summaryJob(['trace_1']),
      summaryJob(['trace_1', 'trace_2']),
    ]);
    const materializeSummariesForTraceIds = vi.fn(async () => undefined);
    const enqueueAutomaticRunsForTraces = vi.fn(async () => ({
      conversations: 1,
      runsCreated: 5,
    }));

    const loop = startTraceSummaryMaterializationLoop(
      {
        traceStore: { materializeSummariesForTraceIds } as unknown as TraceStore,
        traceSummaryMaterializationQueue: queue,
        diagnosticRuleService: { enqueueAutomaticRunsForTraces },
      },
      traceSummaryMaterializationConfig(),
    );
    await loop?.stop();

    expect(materializeSummariesForTraceIds).toHaveBeenCalledWith('project_1', [
      'trace_1',
      'trace_2',
    ]);
    expect(enqueueAutomaticRunsForTraces).toHaveBeenCalledWith('project_1', {
      traceIds: ['trace_1', 'trace_2'],
    });
    expect(queue.acked.flatMap((job) => job.traceIds)).toEqual(['trace_1', 'trace_1', 'trace_2']);
  });

  it('keeps the durable summary job retryable when downstream analysis dispatch fails', async () => {
    const queue = new StaticSummaryQueue([summaryJob(['trace_1'])]);
    const materializeSummariesForTraceIds = vi.fn(async () => undefined);
    const enqueueAutomaticRunsForTraces = vi.fn(async () => {
      throw new Error('analysis queue unavailable');
    });

    const loop = startTraceSummaryMaterializationLoop(
      {
        traceStore: { materializeSummariesForTraceIds } as unknown as TraceStore,
        traceSummaryMaterializationQueue: queue,
        diagnosticRuleService: { enqueueAutomaticRunsForTraces },
      },
      traceSummaryMaterializationConfig(),
    );
    await loop?.stop();

    expect(materializeSummariesForTraceIds).toHaveBeenCalledWith('project_1', ['trace_1']);
    expect(queue.acked).toEqual([]);
    expect(queue.nacked).toEqual([
      {
        job: expect.objectContaining({ traceIds: ['trace_1'] }),
        error: 'analysis queue unavailable',
      },
    ]);
  });

  it('enqueues diagnostic rule runs when it is the only analysis pipeline', async () => {
    const queue = new StaticSummaryQueue([summaryJob(['trace_1', 'trace_2'])]);
    const materializeSummariesForTraceIds = vi.fn(async () => undefined);
    const enqueueAutomaticRunsForTraces = vi.fn(async () => ({
      matchedConversations: 1,
      runsCreated: 1,
    }));

    const loop = startTraceSummaryMaterializationLoop(
      {
        traceStore: { materializeSummariesForTraceIds } as unknown as TraceStore,
        traceSummaryMaterializationQueue: queue,
        diagnosticRuleService: { enqueueAutomaticRunsForTraces },
      },
      traceSummaryMaterializationConfig(),
    );
    await loop?.stop();

    expect(enqueueAutomaticRunsForTraces).toHaveBeenCalledWith('project_1', {
      traceIds: ['trace_1', 'trace_2'],
    });
    expect(queue.acked.flatMap((job) => job.traceIds)).toEqual(['trace_1', 'trace_2']);
  });
});

describe('Node Finding work item synchronization', () => {
  it('reconciles each project immediately', async () => {
    const sync = vi.fn(async () => ({ checked: 1, updated: 1, failed: 0 }));
    const loop = startFindingWorkItemSyncLoop(
      {
        service: { sync },
        workspaceCatalog: {
          listProjects: vi.fn(async () => [
            { id: 'project_1', organizationId: 'org_1' },
            { id: 'project_2', organizationId: 'org_2' },
          ]),
        },
      },
      { intervalMs: 1000 },
    );
    await Promise.resolve();
    await loop?.stop();

    expect(sync).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledWith('project_1');
    expect(sync).toHaveBeenCalledWith('project_2');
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

describe('Node diagnostics direct service', () => {
  it('does not claim jobs without a diagnostic service', () => {
    const claim = vi.fn();
    const queue = { claim } as unknown as LibsqlDiagnosticsQueue;
    expect(
      startDiagnosticsLoop(undefined, queue, { intervalMs: 1_000, batchSize: 1, lockMs: 60_000 }),
    ).toBeNull();
    expect(claim).not.toHaveBeenCalled();
  });

  it('dispatches and acknowledges jobs using the injected service', async () => {
    const job = createDiagnosticBackfillTask({
      backfillId: 'backfill_1',
      projectId: 'project_1',
      ruleId: 'rule_1',
      startMs: 0,
      endMs: 1_000,
      maxConversations: 10,
      createdAt: 1_000,
    });
    const claimedJob = {
      job,
      attempts: 2,
      maxAttempts: 3,
      receipt: { scopeKey: job.scopeKey, revision: job.revision, receipt: 'receipt_1' },
    };
    const queue = {
      claim: vi.fn(async () => [claimedJob]),
      renew: vi.fn(async () => true),
      ack: vi.fn(async () => undefined),
      nack: vi.fn(async () => undefined),
    };
    const service = {
      processJob: vi.fn(async () => undefined),
      processBackfillPage: vi.fn(async function (this: unknown) {
        expect(this).toBe(service);
      }),
    };
    const loop = startDiagnosticsLoop(service, queue as unknown as LibsqlDiagnosticsQueue, {
      intervalMs: 1_000,
      batchSize: 1,
      lockMs: 60_000,
    });
    try {
      expect(loop).not.toBeNull();
      await vi.waitFor(() => expect(queue.ack).toHaveBeenCalledWith(claimedJob));
      expect(service.processBackfillPage).toHaveBeenCalledWith(job, 2);
      expect(service.processJob).not.toHaveBeenCalled();
      expect(queue.nack).not.toHaveBeenCalled();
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
