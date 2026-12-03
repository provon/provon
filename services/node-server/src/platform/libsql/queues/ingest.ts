import { randomUUID } from 'node:crypto';
import type {
  ClaimedIngestJob,
  IngestJob,
  IngestQueue,
  IngestSignal,
} from '@provon/observability/ingest/queue';
import { IngestBackpressureError } from '@provon/observability/ingest/queue';
import { createIngestQueueWorkerId } from '@provon/observability/ingest/identity';
import type { Client } from '@libsql/client';
import {
  exponentialRetryDelayMs,
  isQueueRecordStatus,
  LibsqlQueueRecordStore,
} from './record-store.js';

export interface LibsqlIngestQueueOptions {
  client: Client;
  workerId?: string;
  maxAttempts?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  maxPendingJobs?: number;
  now?: () => number;
}

type StoredIngestStatus = 'pending' | 'in_progress' | 'dead_letter';

interface StoredIngestJob {
  job: IngestJob;
  status: StoredIngestStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: number;
  lockedUntil: number | null;
  lockedBy: string | null;
  receipt: string | null;
  lastError: string | null;
  completedAt: number | null;
}

interface LibsqlIngestReceipt {
  id: string;
  receipt: string;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_BASE_MS = 1_000;
const DEFAULT_RETRY_MAX_MS = 60_000;
const DEFAULT_MAX_PENDING_JOBS = 10_000;

/**
 * Durable ingest queue backed by libSQL.
 *
 * Unlike the Cloudflare runtime — whose queue is opaque and therefore needs a
 * separate admission table to track in-flight work — this table *is* the queue.
 * Admission is answered by counting live rows in the project scope, so there is
 * no second copy of the same state to keep reconciled.
 */
export class LibsqlIngestQueue implements IngestQueue {
  private readonly store: LibsqlQueueRecordStore<StoredIngestJob>;
  private readonly workerId: string;
  private readonly maxAttempts: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly maxPendingJobs: number;
  private readonly now: () => number;

  constructor(opts: LibsqlIngestQueueOptions) {
    this.store = new LibsqlQueueRecordStore({
      client: opts.client,
      tableName: 'ingest_jobs',
      queueName: 'ingest',
      parse: parseStoredIngestJob,
      keyOf: (record) => record.job.id,
      scopeOf: (record) => record.job.projectId,
      payloadVersion: 1,
      ...(opts.now ? { now: opts.now } : {}),
    });
    this.workerId = opts.workerId ?? createIngestQueueWorkerId();
    this.maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryBaseMs = opts.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    this.retryMaxMs = opts.retryMaxMs ?? DEFAULT_RETRY_MAX_MS;
    this.maxPendingJobs = opts.maxPendingJobs ?? DEFAULT_MAX_PENDING_JOBS;
    this.now = opts.now ?? (() => Date.now());
  }

  async enqueue(job: IngestJob): Promise<void> {
    await this.store.transaction(async (store) => {
      const pendingJobs = await store.countLive(job.projectId);
      if (pendingJobs >= this.maxPendingJobs) {
        throw new IngestBackpressureError(this.backpressured(pendingJobs));
      }
      await store.write({
        job,
        status: 'pending',
        attempts: 0,
        maxAttempts: this.maxAttempts,
        nextRunAt: this.now(),
        lockedUntil: null,
        lockedBy: null,
        receipt: null,
        lastError: null,
        completedAt: null,
      });
    });
  }

  async getBackpressure(opts: { projectId: string; signal: IngestSignal; nowMs?: number }) {
    const pendingJobs = await this.store.transaction((store) => store.countLive(opts.projectId));
    return pendingJobs >= this.maxPendingJobs
      ? this.backpressured(pendingJobs)
      : { isBackpressured: false, pendingJobs, maxPendingJobs: this.maxPendingJobs };
  }

  async cleanupCompleted(opts: { olderThanMs: number; nowMs?: number }): Promise<number> {
    const now = opts.nowMs ?? this.now();
    const expiresBefore = now - Math.max(0, Math.floor(opts.olderThanMs));
    return this.store.transaction((store) => store.deleteCompletedBefore(expiresBefore));
  }

  async claim(opts: { max: number; lockMs: number; nowMs?: number }): Promise<ClaimedIngestJob[]> {
    if (opts.max <= 0) return [];
    return this.store.transaction(async (store) => {
      const now = opts.nowMs ?? this.now();
      const lockedUntil = now + opts.lockMs;
      const eligible = await store.selectDue({ nowMs: now, max: opts.max });

      const claims: ClaimedIngestJob[] = [];
      for (const record of eligible) {
        const receipt = randomUUID();
        const next: StoredIngestJob = {
          ...record,
          status: 'in_progress',
          attempts: record.attempts + 1,
          lockedUntil,
          lockedBy: this.workerId,
          receipt,
        };
        await store.write(next);
        claims.push(recordToClaim(next));
      }
      return claims;
    });
  }

  async ack(claim: ClaimedIngestJob): Promise<void> {
    await this.ackMany([claim]);
  }

  async ackMany(claims: readonly ClaimedIngestJob[]): Promise<void> {
    if (claims.length === 0) return;
    await this.store.transaction(async (store) => {
      const acknowledged: string[] = [];
      for (const claim of claims) {
        const receipt = receiptFromClaim(claim);
        const record = await store.read(receipt.id);
        // A reclaimed lease now belongs to another worker; acking it here would
        // delete work that worker is still processing.
        if (!record || record.receipt !== receipt.receipt) continue;
        acknowledged.push(receipt.id);
      }
      await store.deleteMany(acknowledged);
    });
  }

  async defer(claim: ClaimedIngestJob, opts: { nowMs?: number } = {}): Promise<void> {
    await this.store.transaction(async (store) => {
      const receipt = receiptFromClaim(claim);
      const record = await store.read(receipt.id);
      if (!record || record.receipt !== receipt.receipt) return;
      await store.write({
        ...record,
        status: 'pending',
        attempts: Math.max(0, record.attempts - 1),
        nextRunAt: opts.nowMs ?? this.now(),
        lockedUntil: null,
        lockedBy: null,
        receipt: null,
      });
    });
  }

  async renew(
    claims: readonly ClaimedIngestJob[],
    opts: { lockMs: number; nowMs?: number },
  ): Promise<void> {
    if (claims.length === 0) return;
    await this.store.transaction(async (store) => {
      const now = opts.nowMs ?? this.now();
      const lockedUntil = now + opts.lockMs;
      for (const claim of claims) {
        const receipt = receiptFromClaim(claim);
        const record = await store.read(receipt.id);
        if (!record || record.receipt !== receipt.receipt) continue;
        await store.write({ ...record, lockedUntil, lockedBy: this.workerId });
      }
    });
  }

  async nack(claim: ClaimedIngestJob, opts: { error: string; nowMs?: number }): Promise<void> {
    await this.store.transaction(async (store) => {
      const receipt = receiptFromClaim(claim);
      const record = await store.read(receipt.id);
      if (!record || record.receipt !== receipt.receipt) return;
      const now = opts.nowMs ?? this.now();
      const giveUp = claim.attempts >= claim.maxAttempts;
      if (giveUp) {
        await store.write({
          ...record,
          status: 'dead_letter',
          lockedUntil: null,
          lockedBy: null,
          receipt: null,
          lastError: opts.error,
          completedAt: now,
        });
        return;
      }
      await store.write({
        ...record,
        status: 'pending',
        lockedUntil: null,
        lockedBy: null,
        receipt: null,
        lastError: opts.error,
        nextRunAt: now + exponentialRetryDelayMs(claim.attempts, this.retryBaseMs, this.retryMaxMs),
      });
    });
  }

  private backpressured(pendingJobs: number) {
    return {
      isBackpressured: true,
      reason: `ingest queue has ${pendingJobs} pending/in-flight jobs`,
      pendingJobs,
      maxPendingJobs: this.maxPendingJobs,
      retryAfterMs: this.retryMaxMs,
    };
  }
}

function recordToClaim(record: StoredIngestJob): ClaimedIngestJob {
  if (!record.receipt) {
    throw new Error('claimed libSQL ingest job is missing a receipt');
  }
  return {
    ...record.job,
    attempts: record.attempts,
    maxAttempts: record.maxAttempts,
    receipt: {
      id: record.job.id,
      receipt: record.receipt,
    } satisfies LibsqlIngestReceipt,
  };
}

function receiptFromClaim(claim: ClaimedIngestJob): LibsqlIngestReceipt {
  if (!isLibsqlIngestReceipt(claim.receipt) || claim.receipt.id !== claim.id) {
    throw new Error('invalid libSQL ingest receipt');
  }
  return claim.receipt;
}

function isLibsqlIngestReceipt(value: unknown): value is LibsqlIngestReceipt {
  if (typeof value !== 'object' || value === null) return false;
  const receipt = value as Partial<LibsqlIngestReceipt>;
  return (
    typeof receipt.id === 'string' &&
    typeof receipt.receipt === 'string' &&
    receipt.receipt.length > 0
  );
}

function parseStoredIngestJob(raw: string): StoredIngestJob | null {
  try {
    const value = JSON.parse(raw) as Partial<StoredIngestJob>;
    if (!value.job || typeof value.job.id !== 'string') return null;
    if (!isQueueRecordStatus(value.status)) return null;
    return value as StoredIngestJob;
  } catch {
    return null;
  }
}
