import { randomUUID } from 'node:crypto';
import {
  createGatewayTelemetryJobId,
  createGatewayTelemetryWorkerId,
} from '@provon/gateway/telemetry/queue-ids';
import type {
  GatewayTelemetrySink,
  GatewayTelemetrySinkWrite,
} from '@provon/api/gateway/telemetry-sink';
import type { Client } from '@libsql/client';
import {
  exponentialRetryDelayMs,
  isQueueRecordStatus,
  LibsqlQueueRecordStore,
} from './record-store.js';

export interface LibsqlGatewayTelemetryQueueOptions {
  client: Client;
  workerId?: string;
  maxAttempts?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  now?: () => number;
}

export interface ClaimedGatewayTelemetryJob extends GatewayTelemetrySinkWrite {
  id: string;
  receipt: unknown;
  attempts: number;
  maxAttempts: number;
}

type StoredGatewayTelemetryStatus = 'pending' | 'in_progress' | 'dead_letter';

interface StoredGatewayTelemetryJob {
  id: string;
  write: GatewayTelemetrySinkWrite;
  status: StoredGatewayTelemetryStatus;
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

interface LibsqlGatewayTelemetryReceipt {
  id: string;
  receipt: string;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_BASE_MS = 1_000;
const DEFAULT_RETRY_MAX_MS = 60_000;

export class LibsqlGatewayTelemetryQueue implements GatewayTelemetrySink {
  private readonly store: LibsqlQueueRecordStore<StoredGatewayTelemetryJob>;
  private readonly workerId: string;
  private readonly maxAttempts: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly now: () => number;

  constructor(opts: LibsqlGatewayTelemetryQueueOptions) {
    this.store = new LibsqlQueueRecordStore({
      client: opts.client,
      tableName: 'gateway_telemetry_jobs',
      queueName: 'gateway-telemetry',
      parse: parseStoredGatewayTelemetryJob,
      keyOf: (record) => record.id,
      payloadVersion: 1,
      ...(opts.now ? { now: opts.now } : {}),
    });
    this.workerId = opts.workerId ?? createGatewayTelemetryWorkerId();
    this.maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryBaseMs = opts.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    this.retryMaxMs = opts.retryMaxMs ?? DEFAULT_RETRY_MAX_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  async write(input: GatewayTelemetrySinkWrite): Promise<void> {
    await this.store.transaction(async (store) => {
      const now = this.now();
      await store.write({
        id: createGatewayTelemetryJobId(),
        write: input,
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
    });
  }

  async claim(opts: {
    max: number;
    lockMs: number;
    nowMs?: number;
  }): Promise<ClaimedGatewayTelemetryJob[]> {
    if (opts.max <= 0) return [];
    return this.store.transaction(async (store) => {
      const now = opts.nowMs ?? this.now();
      const lockedUntil = now + opts.lockMs;
      const eligible = await store.selectDue({ nowMs: now, max: opts.max });

      const claims: ClaimedGatewayTelemetryJob[] = [];
      for (const record of eligible) {
        const receipt = randomUUID();
        const next: StoredGatewayTelemetryJob = {
          ...record,
          status: 'in_progress',
          attempts: record.attempts + 1,
          lockedUntil,
          lockedBy: this.workerId,
          receipt,
          updatedAt: now,
        };
        await store.write(next);
        claims.push(recordToClaim(next));
      }
      return claims;
    });
  }

  async ack(claim: ClaimedGatewayTelemetryJob): Promise<void> {
    await this.store.transaction(async (store) => {
      const receipt = receiptFromClaim(claim);
      const record = await store.read(receipt.id);
      if (!record || record.receipt !== receipt.receipt) return;
      await store.delete(receipt.id);
    });
  }

  async nack(claim: ClaimedGatewayTelemetryJob, opts: { error: string; nowMs?: number }) {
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
          updatedAt: now,
        });
        return;
      }
      await store.write({
        ...record,
        status: 'pending',
        nextRunAt: now + exponentialRetryDelayMs(claim.attempts, this.retryBaseMs, this.retryMaxMs),
        lockedUntil: null,
        lockedBy: null,
        receipt: null,
        lastError: opts.error,
        updatedAt: now,
      });
    });
  }
}

function recordToClaim(record: StoredGatewayTelemetryJob): ClaimedGatewayTelemetryJob {
  if (!record.receipt) throw new Error('claimed gateway telemetry job is missing a receipt');
  return {
    ...record.write,
    id: record.id,
    attempts: record.attempts,
    maxAttempts: record.maxAttempts,
    receipt: { id: record.id, receipt: record.receipt } satisfies LibsqlGatewayTelemetryReceipt,
  };
}

function receiptFromClaim(claim: ClaimedGatewayTelemetryJob): LibsqlGatewayTelemetryReceipt {
  const receipt = claim.receipt as Partial<LibsqlGatewayTelemetryReceipt>;
  if (
    receipt.id !== claim.id ||
    typeof receipt.receipt !== 'string' ||
    receipt.receipt.length === 0
  ) {
    throw new Error('invalid gateway telemetry receipt');
  }
  return { id: receipt.id, receipt: receipt.receipt };
}

function parseStoredGatewayTelemetryJob(raw: string): StoredGatewayTelemetryJob | null {
  try {
    const value = JSON.parse(raw) as Partial<StoredGatewayTelemetryJob>;
    if (!value.id || !value.write || typeof value.id !== 'string') return null;
    if (!isQueueRecordStatus(value.status)) return null;
    return value as StoredGatewayTelemetryJob;
  } catch {
    return null;
  }
}
