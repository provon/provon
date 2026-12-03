import type {
  TraceSummaryMaterializationJob,
  TraceSummaryMaterializationQueue,
  TraceSummaryMaterializationTarget,
} from '@provon/observability/trace-summary/materialization';
import { normalizeTraceSummaryMaterializationTargets } from '@provon/observability/trace-summary/materialization';
import type { TraceSummaryWritableRow } from '../summaries/writable-rows.js';
import type { TraceSummaryAppender } from '../append-only/stores.js';

const MAX_TRACE_IDS_PER_BATCH = 100;
const MAX_TRACE_IDS_PER_DRAIN = 1_000;

export interface TraceSummaryProjector {
  projectTraceSummaries(
    projectId: string,
    targets: readonly TraceSummaryMaterializationTarget[],
  ): Promise<readonly TraceSummaryWritableRow[]>;
}

export interface TraceSummaryMaterialization {
  readonly projector: TraceSummaryProjector;
  readonly appender: TraceSummaryAppender;
}

export interface TraceSummaryMaterializationDrainOptions {
  readonly queue: TraceSummaryMaterializationQueue;
  readonly materialization: TraceSummaryMaterialization;
  readonly batchSize: number;
  readonly lockMs: number;
  readonly stopped?: () => boolean;
  readonly onError?: (input: {
    readonly projectId: TraceSummaryMaterializationJob['projectId'];
    readonly traceCount: number;
    readonly error: string;
  }) => void;
  readonly afterTraceSummariesVisible?: (
    projectId: TraceSummaryMaterializationJob['projectId'],
    traceIds: readonly string[],
  ) => Promise<void>;
}

export interface TraceSummaryMaterializationDrainResult {
  readonly claimed: number;
  readonly succeeded: number;
  readonly failed: number;
}

export async function drainAppendOnlyTraceSummaryMaterializationQueue(
  opts: TraceSummaryMaterializationDrainOptions,
): Promise<TraceSummaryMaterializationDrainResult> {
  let claimed = 0;
  let succeeded = 0;
  let failed = 0;
  const stopped = opts.stopped ?? (() => false);

  while (!stopped()) {
    const jobs = await opts.queue.claim({ max: opts.batchSize, lockMs: opts.lockMs });
    if (jobs.length === 0) break;
    claimed += jobs.length;

    const budgeted = jobsWithinTraceBudget(jobs, MAX_TRACE_IDS_PER_DRAIN);
    if (budgeted.deferred.length > 0) {
      if (!opts.queue.defer) {
        throw new Error('Trace summary queue cannot defer jobs outside the drain trace budget');
      }
      await opts.queue.defer(budgeted.deferred);
    }

    for (const group of materializationJobsByProject(budgeted.active)) {
      const targets = targetsFromJobs(group.jobs);
      const traceIds = uniqueTraceIds(targets.map((target) => target.traceId));
      try {
        for (const targetBatch of chunks(targets, MAX_TRACE_IDS_PER_BATCH)) {
          const rows = await opts.materialization.projector.projectTraceSummaries(
            group.projectId,
            targetBatch,
          );
          assertProjectedEveryTrace(targetBatch, rows);
          await opts.materialization.appender.appendTraceSummaries(group.projectId, rows);
        }
        await opts.afterTraceSummariesVisible?.(group.projectId, traceIds);
        await opts.queue.ack(group.jobs);
        succeeded += group.jobs.length;
      } catch (error) {
        const failure = {
          projectId: group.projectId,
          traceCount: traceIds.length,
          error: errorMessage(error),
        };
        opts.onError?.(failure);
        await opts.queue.nack(group.jobs, { error: failure.error });
        failed += group.jobs.length;
      }
    }

    if (jobs.length < opts.batchSize || budgeted.deferred.length > 0) break;
  }

  return { claimed, succeeded, failed };
}

function jobsWithinTraceBudget(
  jobs: readonly TraceSummaryMaterializationJob[],
  maxTraceIds: number,
): {
  active: TraceSummaryMaterializationJob[];
  deferred: TraceSummaryMaterializationJob[];
} {
  const active: TraceSummaryMaterializationJob[] = [];
  const deferred: TraceSummaryMaterializationJob[] = [];
  let traceIdCount = 0;
  for (const job of jobs) {
    if (active.length > 0 && traceIdCount + job.traceIds.length > maxTraceIds) {
      deferred.push(job);
      continue;
    }
    active.push(job);
    traceIdCount += job.traceIds.length;
  }
  return { active, deferred };
}

function materializationJobsByProject(jobs: readonly TraceSummaryMaterializationJob[]): Array<{
  projectId: TraceSummaryMaterializationJob['projectId'];
  jobs: TraceSummaryMaterializationJob[];
}> {
  const groups = new Map<
    string,
    {
      projectId: TraceSummaryMaterializationJob['projectId'];
      jobs: TraceSummaryMaterializationJob[];
    }
  >();
  for (const job of jobs) {
    const group = groups.get(job.projectId);
    if (group) {
      group.jobs.push(job);
    } else {
      groups.set(job.projectId, { projectId: job.projectId, jobs: [job] });
    }
  }
  return [...groups.values()];
}

function uniqueTraceIds(traceIds: readonly string[]): string[] {
  return [...new Set(traceIds.map((traceId) => traceId.trim()).filter(Boolean))];
}

function* chunks<T>(items: readonly T[], size: number): Generator<readonly T[]> {
  for (let offset = 0; offset < items.length; offset += size) {
    yield items.slice(offset, offset + size);
  }
}

function targetsFromJobs(
  jobs: readonly TraceSummaryMaterializationJob[],
): TraceSummaryMaterializationTarget[] {
  return normalizeTraceSummaryMaterializationTargets(
    jobs.flatMap((job) =>
      job.traceIds.map((traceId) => ({
        traceId,
        ...(job.eventDate ? { eventDate: job.eventDate } : {}),
      })),
    ),
  );
}

function assertProjectedEveryTrace(
  targets: readonly TraceSummaryMaterializationTarget[],
  rows: readonly TraceSummaryWritableRow[],
): void {
  const expectedTraceCount = uniqueTraceIds(targets.map((target) => target.traceId)).length;
  if (rows.length >= expectedTraceCount) return;
  throw new Error(
    `Trace summary materialization did not produce all required rows: ` +
      `${rows.length}/${expectedTraceCount} trace summaries projected`,
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
