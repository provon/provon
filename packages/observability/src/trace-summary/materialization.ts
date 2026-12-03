import { normalizeEventDate, type EventDateString } from '../event-date.js';

export interface TraceSummaryMaterializationTarget {
  readonly traceId: string;
  readonly eventDate?: EventDateString;
}

export type TraceSummaryMaterializationInput =
  | string
  | (Omit<TraceSummaryMaterializationTarget, 'eventDate'> & { readonly eventDate?: string });

export interface TraceSummaryMaterializationJob {
  projectId: string;
  traceIds: readonly string[];
  eventDate?: string;
  receipt: unknown;
  attempts: number;
  maxAttempts: number;
}

/**
 * Materialization queue.
 *
 * Work is claimed and settled in batches because that is how the drain loop
 * uses it: one materialization covers every trace in a group, so the whole
 * group succeeds or fails together. Settling per job would make the adapter pay
 * a round trip per record while holding the queue's writer.
 */
export interface TraceSummaryMaterializationQueue {
  requestTraceSummaryMaterialization(
    projectId: string,
    targets: readonly TraceSummaryMaterializationInput[],
  ): Promise<void>;
  claim(opts: {
    max: number;
    lockMs: number;
    nowMs?: number;
  }): Promise<TraceSummaryMaterializationJob[]>;
  /** Mark every job in the batch done. */
  ack(jobs: readonly TraceSummaryMaterializationJob[]): Promise<void>;
  /** Release the batch without treating it as a failure. */
  defer?(jobs: readonly TraceSummaryMaterializationJob[]): Promise<void>;
  /** Fail the batch; implementations retry or dead-letter per job attempts. */
  nack(
    jobs: readonly TraceSummaryMaterializationJob[],
    opts: { error: string; nowMs?: number },
  ): Promise<void>;
}

export interface TraceSummaryMaterializer {
  materializeSummariesForTraceIds(projectId: string, traceIds: readonly string[]): Promise<void>;
}

export interface TraceSummaryMaterializationDrainOptions {
  queue: TraceSummaryMaterializationQueue;
  materializer: TraceSummaryMaterializer;
  batchSize: number;
  lockMs: number;
  stopped?: () => boolean;
  /** Runs after summary writes are visible and before the corresponding jobs are acknowledged. */
  afterTraceSummariesVisible?: (projectId: string, traceIds: readonly string[]) => Promise<void>;
}

export interface TraceSummaryMaterializationDrainResult {
  claimed: number;
  succeeded: number;
  failed: number;
}

export function normalizeTraceSummaryMaterializationTargets(
  targets: readonly TraceSummaryMaterializationInput[],
): TraceSummaryMaterializationTarget[] {
  const seen = new Set<string>();
  const normalizedTargets: TraceSummaryMaterializationTarget[] = [];
  for (const target of targets) {
    const normalized = normalizeMaterializationTarget(target);
    if (!normalized) continue;
    const key = `${normalized.traceId}|${normalized.eventDate ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalizedTargets.push(normalized);
  }
  return normalizedTargets;
}

export async function drainTraceSummaryMaterializationQueue(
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

    for (const group of materializationJobsByProjectAndEventDate(jobs)) {
      const targets = normalizeTraceSummaryMaterializationTargets(
        group.jobs.flatMap((job) =>
          job.traceIds.map((traceId) => ({
            traceId,
            ...(job.eventDate ? { eventDate: job.eventDate } : {}),
          })),
        ),
      );
      const traceIds = uniqueTraceIds(targets.map((target) => target.traceId));
      try {
        await opts.materializer.materializeSummariesForTraceIds(group.projectId, traceIds);
        await opts.afterTraceSummariesVisible?.(group.projectId, traceIds);
        await opts.queue.ack(group.jobs);
        succeeded += group.jobs.length;
      } catch (error) {
        await opts.queue.nack(group.jobs, { error: errorMessage(error) });
        failed += group.jobs.length;
      }
    }

    if (jobs.length < opts.batchSize) break;
  }

  return { claimed, succeeded, failed };
}

export function isTraceSummaryMaterializer(value: unknown): value is TraceSummaryMaterializer {
  return (
    typeof value === 'object' &&
    value !== null &&
    'materializeSummariesForTraceIds' in value &&
    typeof value.materializeSummariesForTraceIds === 'function'
  );
}

function materializationJobsByProjectAndEventDate(
  jobs: readonly TraceSummaryMaterializationJob[],
): Array<{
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
    const key = `${job.projectId}|${job.eventDate ?? ''}`;
    const group = groups.get(key);
    if (group) {
      group.jobs.push(job);
    } else {
      groups.set(key, { projectId: job.projectId, jobs: [job] });
    }
  }
  return [...groups.values()];
}

function uniqueTraceIds(traceIds: readonly string[]): string[] {
  return [...new Set(traceIds.map((traceId) => traceId.trim()).filter(Boolean))];
}

function normalizeMaterializationTarget(
  target: TraceSummaryMaterializationInput,
): TraceSummaryMaterializationTarget | null {
  if (typeof target === 'string') {
    const traceId = target.trim();
    return traceId ? { traceId } : null;
  }
  const traceId = target.traceId.trim();
  if (!traceId) return null;
  const eventDate = normalizeEventDate(target.eventDate);
  return {
    traceId,
    ...(eventDate ? { eventDate } : {}),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
