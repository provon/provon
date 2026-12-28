import { randomUUID } from 'node:crypto';
import type { Client } from '@libsql/client';
import {
  isCheckTask,
  type CheckTaskDispatcher,
  type CheckTask,
  type CheckTaskProgress,
} from '@provon/api/checks/tasks';
import {
  enqueueTask,
  claimTask,
  renewTaskLease,
  settleTask,
  type CheckTaskState,
  type ClaimedCheckTask,
  type CheckTaskReceipt,
} from '@provon/api/checks/task-state';
import {
  exponentialRetryDelayMs,
  isQueueRecordStatus,
  LibsqlQueueRecordStore,
} from './record-store.js';

export type { ClaimedCheckTask } from '@provon/api/checks/task-state';

export interface LibsqlChecksQueueOptions {
  client: Client;
  maxAttempts?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  now?: () => number;
}

export class LibsqlChecksQueue implements CheckTaskDispatcher {
  private readonly store: LibsqlQueueRecordStore<CheckTaskState>;
  private readonly maxAttempts: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly now: () => number;

  constructor(opts: LibsqlChecksQueueOptions) {
    this.store = new LibsqlQueueRecordStore({
      client: opts.client,
      tableName: 'conversation_analysis_jobs',
      queueName: 'checks',
      parse: parseStoredRecord,
      keyOf: (record) => record.job.scopeKey,
      payloadVersion: 1,
      ...(opts.now ? { now: opts.now } : {}),
    });
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.retryBaseMs = opts.retryBaseMs ?? 1_000;
    this.retryMaxMs = opts.retryMaxMs ?? 60_000;
    this.now = opts.now ?? Date.now;
  }

  dispatch(job: CheckTask) {
    return this.store.transaction(async (store) => {
      const current = await store.read(job.scopeKey);
      const result = enqueueTask(current, job, this.maxAttempts);
      if (result.state !== current) await store.write(result.state);
      return result.outcome;
    });
  }

  status(scopeKey: string, revision: string): Promise<CheckTaskProgress | null> {
    return this.store.transaction(async (store) => {
      const state = await store.read(scopeKey);
      if (!state) return null;
      if (state.nextJob?.revision === revision) return { status: 'pending', error: null };
      if (state.job.revision !== revision) return { status: 'superseded', error: null };
      return {
        status: state.status === 'dead_letter' ? 'failed' : state.status,
        error: state.lastError,
      };
    });
  }

  async claim(input: { max: number; lockMs: number; nowMs?: number }): Promise<ClaimedCheckTask[]> {
    if (input.max <= 0) return [];
    return this.store.transaction(async (store) => {
      const now = input.nowMs ?? this.now();
      const eligible = await store.selectDue({ nowMs: now, max: input.max });
      const claims: ClaimedCheckTask[] = [];
      for (const current of eligible) {
        const result = claimTask(current, { now, lockMs: input.lockMs, receipt: randomUUID() });
        if (result.state && result.state !== current) await store.write(result.state);
        if (result.claim.state === 'claimed') claims.push(result.claim);
      }
      return claims;
    });
  }

  renew(claim: ClaimedCheckTask, input: { lockMs: number; nowMs?: number }): Promise<boolean> {
    return this.store.transaction(async (store) => {
      const receipt = receiptFromClaim(claim);
      const next = renewTaskLease(await store.read(receipt.scopeKey), receipt, {
        now: input.nowMs ?? this.now(),
        lockMs: input.lockMs,
      });
      if (!next) return false;
      await store.write(next);
      return true;
    });
  }

  ack(claim: ClaimedCheckTask): Promise<void> {
    return this.settle(claim, { now: this.now() });
  }

  nack(
    claim: ClaimedCheckTask,
    input: { error: string; nowMs?: number; retryable?: boolean },
  ): Promise<void> {
    return this.settle(claim, {
      now: input.nowMs ?? this.now(),
      error: input.error,
      retryable: input.retryable,
      retryDelayMs: exponentialRetryDelayMs(claim.attempts, this.retryBaseMs, this.retryMaxMs),
    });
  }

  private settle(claim: ClaimedCheckTask, result: Parameters<typeof settleTask>[2]): Promise<void> {
    return this.store.transaction(async (store) => {
      const receipt = receiptFromClaim(claim);
      const current = await store.read(receipt.scopeKey);
      const next = settleTask(current, receipt, result);
      if (next === current) return;
      if (next) await store.write(next);
      else await store.delete(receipt.scopeKey);
    });
  }
}

function receiptFromClaim(claim: ClaimedCheckTask): CheckTaskReceipt {
  const receipt = claim.receipt;
  if (
    !receipt ||
    typeof receipt.scopeKey !== 'string' ||
    typeof receipt.revision !== 'string' ||
    typeof receipt.receipt !== 'string'
  ) {
    throw new Error('Invalid conversation analysis job receipt.');
  }
  return receipt;
}

function parseStoredRecord(raw: string): CheckTaskState | null {
  try {
    const value = JSON.parse(raw) as Partial<CheckTaskState>;
    if (!isCheckTask(value.job)) return null;
    if (
      value.nextJob !== null &&
      (!isCheckTask(value.nextJob) || value.nextJob.scopeKey !== value.job.scopeKey)
    )
      return null;
    if (!isQueueRecordStatus(value.status)) return null;
    if (
      typeof value.attempts !== 'number' ||
      typeof value.maxAttempts !== 'number' ||
      typeof value.nextRunAt !== 'number'
    )
      return null;
    return value as CheckTaskState;
  } catch {
    return null;
  }
}
