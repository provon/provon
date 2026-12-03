import { randomUUID } from 'node:crypto';
import type {
  TraceSummaryMaterializationInput,
  TraceSummaryMaterializationJob,
  TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';
import { normalizeTraceSummaryMaterializationTargets } from '@provon/observability/trace-summary/materialization';
import type { Client } from '@libsql/client';
import {
  exponentialRetryDelayMs,
  isQueueRecordStatus,
  LibsqlQueueRecordStore,
  type QueueRecordTransaction,
} from './record-store.js';

export interface LibsqlTraceSummaryQueueOptions {
  client: Client;
  workerId?: string;
  maxAttempts?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  now?: () => number;
}

type StoredSummaryStatus = 'pending' | 'in_progress' | 'dead_letter';

interface StoredSummaryJob {
  projectId: string;
  traceId: string;
  eventDate?: string;
  status: StoredSummaryStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: number;
  lockedUntil: number | null;
  lockedBy: string | null;
  receipt: string | null;
  lastError: string | null;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

interface LibsqlSummaryReceipt {
  key: string;
  receipt: string;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_BASE_MS = 1_000;
const DEFAULT_RETRY_MAX_MS = 60_000;

export class LibsqlTraceSummaryQueue implements TraceSummaryMaterializationQueue {
  private readonly store: LibsqlQueueRecordStore<StoredSummaryJob>;
  private readonly workerId: string;
  private readonly maxAttempts: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly now: () => number;

  constructor(opts: LibsqlTraceSummaryQueueOptions) {
    this.store = new LibsqlQueueRecordStore({
      client: opts.client,
      tableName: 'telemetry_summary_jobs',
      queueName: 'telemetry-summary',
      parse: parseStoredSummaryJob,
      keyOf: (record) => summaryKey(record.projectId, record.traceId),
      payloadVersion: 1,
      ...(opts.now ? { now: opts.now } : {}),
    });
    this.workerId = opts.workerId ?? `summary-${randomUUID()}`;
    this.maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryBaseMs = opts.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    this.retryMaxMs = opts.retryMaxMs ?? DEFAULT_RETRY_MAX_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  async requestTraceSummaryMaterialization(
    projectId: string,
    targets: readonly TraceSummaryMaterializationInput[],
  ): Promise<void> {
    const normalized = normalizeTraceSummaryMaterializationTargets(targets);
    if (normalized.length === 0) return;
    await this.store.transaction(async (store) => {
      const now = this.now();
      for (const target of normalized) {
        await store.write({
          projectId,
          traceId: target.traceId,
          ...(target.eventDate ? { eventDate: target.eventDate } : {}),
          status: 'pending',
          attempts: 0,
          maxAttempts: this.maxAttempts,
          nextRunAt: now,
          lockedUntil: null,
          lockedBy: null,
          receipt: null,
          lastError: null,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        });
      }
    });
  }

  async claim(opts: {
    max: number;
    lockMs: number;
    nowMs?: number;
  }): Promise<TraceSummaryMaterializationJob[]> {
    if (opts.max <= 0) return [];
    return this.store.transaction(async (store) => {
      const now = opts.nowMs ?? this.now();
      const lockedUntil = now + opts.lockMs;
      const eligible = await store.selectDue({ nowMs: now, max: opts.max });
      if (eligible.length === 0) return [];

      const claimed = eligible.map((record) => ({
        ...record,
        status: 'in_progress' as const,
        attempts: record.attempts + 1,
        lockedUntil,
        lockedBy: this.workerId,
        receipt: randomUUID(),
        updatedAt: now,
      }));
      await store.writeMany(claimed);
      return claimed.map((record) => ({
        projectId: record.projectId,
        traceIds: [record.traceId],
        ...(record.eventDate ? { eventDate: record.eventDate } : {}),
        attempts: record.attempts,
        maxAttempts: record.maxAttempts,
        receipt: {
          key: summaryKey(record.projectId, record.traceId),
          receipt: record.receipt,
        } satisfies LibsqlSummaryReceipt,
      }));
    });
  }

  async ack(jobs: readonly TraceSummaryMaterializationJob[]): Promise<void> {
    if (jobs.length === 0) return;
    await this.store.transaction(async (store) => {
      const held = await this.recordsStillHeld(store, jobs);
      await store.deleteMany(held.map((entry) => entry.receipt.key));
    });
  }

  async nack(
    jobs: readonly TraceSummaryMaterializationJob[],
    opts: { error: string; nowMs?: number },
  ): Promise<void> {
    if (jobs.length === 0) return;
    await this.store.transaction(async (store) => {
      const now = opts.nowMs ?? this.now();
      const held = await this.recordsStillHeld(store, jobs);
      const next = held.map(({ job, record }) =>
        job.attempts >= job.maxAttempts
          ? {
              ...record,
              status: 'dead_letter' as const,
              lockedUntil: null,
              lockedBy: null,
              receipt: null,
              lastError: opts.error,
              completedAt: now,
              updatedAt: now,
            }
          : {
              ...record,
              status: 'pending' as const,
              nextRunAt:
                now + exponentialRetryDelayMs(job.attempts, this.retryBaseMs, this.retryMaxMs),
              lockedUntil: null,
              lockedBy: null,
              receipt: null,
              lastError: opts.error,
              updatedAt: now,
            },
      );
      await store.writeMany(next);
    });
  }

  /**
   * Records whose stored receipt still matches the claim.
   *
   * A lease that expired and was reclaimed by another worker belongs to that
   * worker now, so settling it here would discard work still in progress.
   */
  private async recordsStillHeld(
    store: QueueRecordTransaction<StoredSummaryJob>,
    jobs: readonly TraceSummaryMaterializationJob[],
  ): Promise<
    {
      job: TraceSummaryMaterializationJob;
      record: StoredSummaryJob;
      receipt: LibsqlSummaryReceipt;
    }[]
  > {
    const receipts = jobs.map((job) => ({ job, receipt: receiptFromJob(job) }));
    const records = await store.readMany(receipts.map((entry) => entry.receipt.key));
    const byKey = new Map(
      records.map((record) => [summaryKey(record.projectId, record.traceId), record]),
    );
    return receipts.flatMap(({ job, receipt }) => {
      const record = byKey.get(receipt.key);
      return record && record.receipt === receipt.receipt ? [{ job, record, receipt }] : [];
    });
  }
}

function summaryKey(projectId: string, traceId: string): string {
  return `${projectId}|${traceId}`;
}

function receiptFromJob(job: TraceSummaryMaterializationJob): LibsqlSummaryReceipt {
  const receipt = job.receipt as Partial<LibsqlSummaryReceipt>;
  if (typeof receipt.key !== 'string' || typeof receipt.receipt !== 'string') {
    throw new Error('invalid libSQL summary materialization receipt');
  }
  return { key: receipt.key, receipt: receipt.receipt };
}

function parseStoredSummaryJob(raw: string): StoredSummaryJob | null {
  try {
    const value = JSON.parse(raw) as Partial<StoredSummaryJob>;
    if (typeof value.projectId !== 'string' || typeof value.traceId !== 'string') return null;
    if (!isQueueRecordStatus(value.status)) return null;
    return value as StoredSummaryJob;
  } catch {
    return null;
  }
}
