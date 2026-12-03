import { describe, expect, it, vi } from 'vitest';
import type {
  TraceSummaryMaterializationJob,
  TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';
import { drainAppendOnlyTraceSummaryMaterializationQueue } from './append-only-trace-summary-materialization.js';

function job(
  receipt: string,
  projectId: string,
  traceIds: string[],
): TraceSummaryMaterializationJob {
  return {
    projectId,
    traceIds,
    receipt,
    attempts: 1,
    maxAttempts: 3,
  };
}

describe('append-only trace summary materialization', () => {
  it('groups jobs by project, chunks projections, writes rows, and acks after visibility', async () => {
    const jobs = [
      job(
        'j1',
        'p1',
        Array.from({ length: 75 }, (_, index) => `a${index}`),
      ),
      job(
        'j2',
        'p1',
        Array.from({ length: 50 }, (_, index) => `b${index}`),
      ),
    ];
    const ack = vi.fn(async () => undefined);
    const visible = vi.fn(async () => undefined);
    const projectedBatchSizes: number[] = [];
    const appendedBatchSizes: number[] = [];
    const queue: TraceSummaryMaterializationQueue = {
      requestTraceSummaryMaterialization: vi.fn(async () => undefined),
      claim: vi.fn(async () => jobs),
      ack,
      nack: vi.fn(async () => undefined),
    };

    const result = await drainAppendOnlyTraceSummaryMaterializationQueue({
      queue,
      batchSize: 10,
      lockMs: 1_000,
      materialization: {
        projector: {
          async projectTraceSummaries(_projectId, targets) {
            projectedBatchSizes.push(targets.length);
            return targets.map((target) => ({ trace_id: target.traceId }) as never);
          },
        },
        appender: {
          async appendTraceSummaries(_projectId, rows) {
            appendedBatchSizes.push(rows.length);
          },
        },
      },
      afterTraceSummariesVisible: visible,
    });

    expect(result).toEqual({ claimed: 2, succeeded: 2, failed: 0 });
    expect(projectedBatchSizes).toEqual([100, 25]);
    expect(appendedBatchSizes).toEqual([100, 25]);
    expect(visible).toHaveBeenCalledWith('p1', expect.arrayContaining(['a0', 'b49']));
    // Both jobs belong to p1, so the group settles in a single batched ack.
    expect(ack).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledWith(jobs);
  });

  it('nacks a project group when projected summaries do not cover every target trace', async () => {
    const jobs = [job('j1', 'p1', ['trace-1'])];
    const nack = vi.fn(async () => undefined);
    const onError = vi.fn();
    const queue: TraceSummaryMaterializationQueue = {
      requestTraceSummaryMaterialization: vi.fn(async () => undefined),
      claim: vi.fn(async () => jobs),
      ack: vi.fn(async () => undefined),
      nack,
    };

    const result = await drainAppendOnlyTraceSummaryMaterializationQueue({
      queue,
      batchSize: 10,
      lockMs: 1_000,
      materialization: {
        projector: { projectTraceSummaries: vi.fn(async () => []) },
        appender: { appendTraceSummaries: vi.fn(async () => undefined) },
      },
      onError,
    });

    expect(result).toEqual({ claimed: 1, succeeded: 0, failed: 1 });
    expect(nack).toHaveBeenCalledWith([jobs[0]], {
      error: expect.stringMatching(/did not produce all required rows/),
    });
    expect(onError).toHaveBeenCalledWith({
      projectId: 'p1',
      traceCount: 1,
      error: expect.stringMatching(/did not produce all required rows/),
    });
  });
});
