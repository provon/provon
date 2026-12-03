import { describe, expect, it, vi } from 'vitest';
import {
  CloudflareTraceSummaryMaterializationQueue,
  type CloudflareTraceSummaryMaterializationMessage,
} from '../../platform/queues/trace-summary-materialization-queue.js';
import type { CloudflareMessageBatch } from '../../platform/queues/queue-message.js';
import type { TelemetryPipelineRuntime } from '../composition.js';
import { drainTraceSummaryMaterialization } from './materialize.js';
import type {
  TraceSummaryMaterializationJob,
  TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';

describe('drainTraceSummaryMaterialization', () => {
  it('limits each merged projection and append to 100 trace ids', async () => {
    const traceIds = Array.from({ length: 201 }, (_, index) => `trace_${index}`);
    const queue = new InMemorySummaryMaterializationQueue([
      summaryBatchJob(traceIds.slice(0, 100), '2026-07-16'),
      summaryBatchJob(traceIds.slice(100, 200), '2026-07-16'),
      summaryBatchJob(traceIds.slice(200), '2026-07-16'),
    ]);
    const projectTraceSummaries = vi.fn(async (_projectId, targets) => targets.map(() => ({})));
    const appendTraceSummaries = vi.fn(async () => undefined);
    const runtime = {
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: {
        projector: { projectTraceSummaries },
        appender: { appendTraceSummaries },
      },
    } as unknown as TelemetryPipelineRuntime;

    await drainTraceSummaryMaterialization({}, runtime);

    expect(projectTraceSummaries.mock.calls.map(([, targets]) => targets.length)).toEqual([
      100, 100, 1,
    ]);
    expect(appendTraceSummaries.mock.calls.map(([, rows]) => rows.length)).toEqual([100, 100, 1]);
    expect(queue.acked).toHaveLength(3);
    expect(queue.nacked).toEqual([]);
  });

  it('defers summary messages outside the per-invocation trace budget', async () => {
    const jobs = Array.from({ length: 11 }, (_, index) =>
      summaryBatchJob(
        Array.from({ length: 100 }, (__, traceIndex) => `trace_${index}_${traceIndex}`),
        '2026-07-16',
      ),
    );
    const queue = new InMemorySummaryMaterializationQueue(jobs);
    const runtime = {
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: {
        projector: {
          projectTraceSummaries: vi.fn(async (_projectId, targets) => targets.map(() => ({}))),
        },
        appender: { appendTraceSummaries: vi.fn(async () => undefined) },
      },
    } as unknown as TelemetryPipelineRuntime;

    await drainTraceSummaryMaterialization({}, runtime);

    expect(queue.acked).toHaveLength(10);
    expect(queue.deferred).toHaveLength(1);
    expect(queue.nacked).toEqual([]);
  });

  it('does not ack any merged messages when a later logical append fails', async () => {
    const traceIds = Array.from({ length: 101 }, (_, index) => `trace_${index}`);
    const queue = new InMemorySummaryMaterializationQueue([
      summaryBatchJob(traceIds.slice(0, 100), '2026-07-16'),
      summaryBatchJob(traceIds.slice(100), '2026-07-16'),
    ]);
    const projectTraceSummaries = vi.fn(async (_projectId, targets) => targets.map(() => ({})));
    const appendTraceSummaries = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('second append failed'));
    const runtime = {
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: {
        projector: { projectTraceSummaries },
        appender: { appendTraceSummaries },
      },
    } as unknown as TelemetryPipelineRuntime;

    await drainTraceSummaryMaterialization({}, runtime);

    expect(appendTraceSummaries).toHaveBeenCalledTimes(2);
    expect(queue.acked).toEqual([]);
    expect(queue.nacked).toHaveLength(2);
  });

  it('projects dirty trace ids and writes derived summary rows', async () => {
    const queue = new InMemorySummaryMaterializationQueue([
      summaryJob('trace_1'),
      summaryJob('trace_1'),
      summaryJob('trace_2'),
    ]);
    const { materialization, projectTraceSummaries, appendTraceSummaries, rows } =
      summaryMaterialization([{}, {}] as never[]);
    const runtime = {
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: materialization,
    } as unknown as TelemetryPipelineRuntime;

    await drainTraceSummaryMaterialization(
      {
        PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_BATCH_SIZE: '10',
      },
      runtime,
    );

    expect(projectTraceSummaries).toHaveBeenCalledWith('project_1', [
      { traceId: 'trace_1' },
      { traceId: 'trace_2' },
    ]);
    expect(appendTraceSummaries).toHaveBeenCalledWith('project_1', rows);
    expect(queue.acked.flatMap((job) => job.traceIds)).toEqual(['trace_1', 'trace_1', 'trace_2']);
    expect(queue.nacked).toEqual([]);
  });

  it('projects cross-date targets for one project in a single summary request', async () => {
    const queue = new InMemorySummaryMaterializationQueue([
      summaryBatchJob(['trace_1'], '2026-07-16'),
      summaryBatchJob(['trace_1'], '2026-07-17'),
    ]);
    const { materialization, projectTraceSummaries } = summaryMaterialization([{}] as never[]);
    const runtime = {
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: materialization,
    } as unknown as TelemetryPipelineRuntime;

    await drainTraceSummaryMaterialization(
      { PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_BATCH_SIZE: '10' },
      runtime,
    );

    expect(projectTraceSummaries).toHaveBeenCalledOnce();
    expect(projectTraceSummaries).toHaveBeenCalledWith('project_1', [
      { traceId: 'trace_1', eventDate: '2026-07-16' },
      { traceId: 'trace_1', eventDate: '2026-07-17' },
    ]);
    expect(queue.acked).toHaveLength(2);
    expect(queue.nacked).toEqual([]);
  });

  it('enqueues diagnostic rule runs after Worker summary materialization succeeds', async () => {
    const queue = new InMemorySummaryMaterializationQueue([
      summaryJob('trace_1'),
      summaryJob('trace_2'),
    ]);
    const { materialization } = summaryMaterialization([{}, {}] as never[]);
    const enqueueAutomaticRunsForTraces = vi.fn(async () => ({
      conversations: 1,
      runsCreated: 5,
    }));
    const runtime = {
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: materialization,
      diagnosticRuleEnqueuer: { enqueueAutomaticRunsForTraces },
    } as unknown as TelemetryPipelineRuntime;

    await drainTraceSummaryMaterialization(
      {
        PROVON_TELEMETRY_SUMMARY_MATERIALIZATION_BATCH_SIZE: '10',
      },
      runtime,
    );

    expect(enqueueAutomaticRunsForTraces).toHaveBeenCalledWith('project_1', {
      traceIds: ['trace_1', 'trace_2'],
    });
    expect(queue.acked.flatMap((job) => job.traceIds)).toEqual(['trace_1', 'trace_2']);
    expect(queue.nacked).toEqual([]);
  });

  it('keeps summary jobs ackable when diagnostic rule enqueue fails', async () => {
    const queue = new InMemorySummaryMaterializationQueue([summaryJob('trace_1')]);
    const { materialization } = summaryMaterialization();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const runtime = {
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: materialization,
      diagnosticRuleEnqueuer: {
        enqueueAutomaticRunsForTraces: vi.fn(async () => {
          throw new Error('enqueue failed');
        }),
      },
    } as unknown as TelemetryPipelineRuntime;

    await drainTraceSummaryMaterialization({}, runtime);

    expect(queue.acked.flatMap((job) => job.traceIds)).toEqual(['trace_1']);
    expect(queue.nacked).toEqual([]);
    expect(error).toHaveBeenCalledWith('[diagnostic-rules] run enqueue failed', expect.any(Error));
    error.mockRestore();
  });

  it('acks Cloudflare summary messages after Worker warehouse materialization succeeds', async () => {
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: { send: vi.fn(async () => undefined) },
    });
    const message = cloudflareSummaryMessage(summaryQueueMessage('trace_1'));
    const { materialization, projectTraceSummaries } = summaryMaterialization();
    const runtime = {
      stores: {},
      traceSummaryMaterialization: materialization,
    } as unknown as TelemetryPipelineRuntime;

    await drainTraceSummaryMaterialization(
      {},
      runtime,
      queue.consumer({
        messages: [message],
      } as CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>),
    );

    expect(projectTraceSummaries).toHaveBeenCalledWith('project_1', [{ traceId: 'trace_1' }]);
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it('nacks summary jobs when Worker warehouse materialization fails', async () => {
    const queue = new InMemorySummaryMaterializationQueue([summaryJob('trace_1')]);
    const { materialization } = summaryMaterialization(new Error('materialization failed'));
    const runtime = {
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: materialization,
    } as unknown as TelemetryPipelineRuntime;

    await drainTraceSummaryMaterialization({}, runtime);

    expect(queue.acked).toEqual([]);
    expect(queue.nacked).toEqual([{ traceIds: ['trace_1'], error: 'materialization failed' }]);
  });

  it('nacks summary jobs when trace summaries are not materialized yet', async () => {
    const queue = new InMemorySummaryMaterializationQueue([summaryJob('trace_1')]);
    const { materialization } = summaryMaterialization([]);
    const runtime = {
      stores: {},
      traceSummaryMaterializationQueue: queue,
      traceSummaryMaterialization: materialization,
    } as unknown as TelemetryPipelineRuntime;

    await drainTraceSummaryMaterialization({}, runtime);

    expect(queue.acked).toEqual([]);
    expect(queue.nacked).toEqual([
      {
        traceIds: ['trace_1'],
        error:
          'Trace summary materialization did not produce all required rows: 0/1 trace summaries projected',
      },
    ]);
  });
});

class InMemorySummaryMaterializationQueue implements TraceSummaryMaterializationQueue {
  readonly acked: TraceSummaryMaterializationJob[] = [];
  readonly deferred: TraceSummaryMaterializationJob[] = [];
  readonly nacked: Array<{ traceIds: readonly string[]; error: string }> = [];
  private claimed = false;

  constructor(private readonly jobs: TraceSummaryMaterializationJob[]) {}

  async requestTraceSummaryMaterialization(): Promise<void> {}

  async claim(opts: { max: number }): Promise<TraceSummaryMaterializationJob[]> {
    if (this.claimed) return [];
    this.claimed = true;
    return this.jobs.slice(0, Math.max(0, opts.max));
  }

  async ack(jobs: readonly TraceSummaryMaterializationJob[]): Promise<void> {
    this.acked.push(...jobs);
  }

  async defer(jobs: readonly TraceSummaryMaterializationJob[]): Promise<void> {
    this.deferred.push(...jobs);
  }

  async nack(
    jobs: readonly TraceSummaryMaterializationJob[],
    opts: { error: string; nowMs?: number },
  ): Promise<void> {
    void opts.nowMs;
    for (const job of jobs) {
      this.nacked.push({ traceIds: job.traceIds, error: opts.error });
    }
  }
}

function summaryJob(traceId: string, projectId = 'project_1'): TraceSummaryMaterializationJob {
  return {
    projectId,
    traceIds: [traceId],
    receipt: traceId,
    attempts: 1,
    maxAttempts: 5,
  };
}

function summaryBatchJob(
  traceIds: readonly string[],
  eventDate?: string,
  projectId = 'project_1',
): TraceSummaryMaterializationJob {
  return {
    projectId,
    traceIds,
    ...(eventDate ? { eventDate } : {}),
    receipt: traceIds.join(','),
    attempts: 1,
    maxAttempts: 5,
  };
}

function summaryQueueMessage(
  traceId: string,
  projectId = 'project_1',
): CloudflareTraceSummaryMaterializationMessage {
  return {
    kind: 'telemetry.summary_materialization',
    projectId,
    traceIds: [traceId],
    createdAtMs: 1,
  };
}

function cloudflareSummaryMessage(body: CloudflareTraceSummaryMaterializationMessage) {
  return {
    id: `${body.projectId}:${body.traceIds.join(',')}`,
    body,
    attempts: 1,
    ack: vi.fn(),
    retry: vi.fn(),
  };
}

function summaryMaterialization(rowsOrError: never[] | Error = [{}] as never[]) {
  const rows = rowsOrError instanceof Error ? undefined : rowsOrError;
  const projectTraceSummaries =
    rowsOrError instanceof Error
      ? vi.fn().mockRejectedValue(rowsOrError)
      : vi.fn().mockResolvedValue(rows);
  const appendTraceSummaries = vi.fn(async () => undefined);
  return {
    materialization: {
      projector: { projectTraceSummaries },
      appender: { appendTraceSummaries },
    },
    projectTraceSummaries,
    rows,
    appendTraceSummaries,
  };
}
