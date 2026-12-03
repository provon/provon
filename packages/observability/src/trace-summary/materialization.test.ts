import { describe, expect, it, vi } from 'vitest';
import {
  drainTraceSummaryMaterializationQueue,
  normalizeTraceSummaryMaterializationTargets,
  type TraceSummaryMaterializationJob,
  type TraceSummaryMaterializationQueue,
} from './materialization.js';

describe('trace summary materialization contract', () => {
  it('normalizes and deduplicates materialization targets', () => {
    expect(
      normalizeTraceSummaryMaterializationTargets([
        ' trace_1 ',
        '',
        'trace_1',
        { traceId: 'trace_2', eventDate: '2026-07-17' },
        { traceId: 'trace_2', eventDate: '2026-07-17' },
      ]),
    ).toEqual([{ traceId: 'trace_1' }, { traceId: 'trace_2', eventDate: '2026-07-17' }]);
  });
});

describe('drainTraceSummaryMaterializationQueue', () => {
  it('coalesces duplicate trace ids before materializing summaries', async () => {
    const projectId = 'project_1';
    const jobs: TraceSummaryMaterializationJob[] = [
      job(projectId, ['trace_1'], 'r1'),
      job(projectId, ['trace_1', 'trace_2'], 'r2'),
    ];
    const queue = new StaticSummaryQueue(jobs);
    const materializeSummariesForTraceIds = vi.fn(async () => undefined);

    await drainTraceSummaryMaterializationQueue({
      queue,
      materializer: { materializeSummariesForTraceIds },
      batchSize: 10,
      lockMs: 30_000,
    });

    expect(materializeSummariesForTraceIds).toHaveBeenCalledWith(projectId, ['trace_1', 'trace_2']);
    expect(queue.ackedReceipts()).toEqual(['r1', 'r2']);
  });
});

class StaticSummaryQueue implements TraceSummaryMaterializationQueue {
  private claimed = false;
  private readonly acked: string[] = [];

  constructor(private readonly jobs: TraceSummaryMaterializationJob[]) {}

  async requestTraceSummaryMaterialization(): Promise<void> {}

  async claim(): Promise<TraceSummaryMaterializationJob[]> {
    if (this.claimed) return [];
    this.claimed = true;
    return this.jobs;
  }

  async ack(jobs: readonly TraceSummaryMaterializationJob[]): Promise<void> {
    for (const job of jobs) this.acked.push(String(job.receipt));
  }

  async nack(): Promise<void> {}

  ackedReceipts(): string[] {
    return this.acked;
  }
}

function job(
  projectId: string,
  traceIds: readonly string[],
  receipt: string,
): TraceSummaryMaterializationJob {
  return {
    projectId,
    traceIds,
    receipt,
    attempts: 1,
    maxAttempts: 5,
  };
}
