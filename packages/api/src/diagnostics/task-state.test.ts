import { describe, expect, it } from 'vitest';
import type { DiagnosticRunTask } from './tasks.js';
import {
  createTaskState,
  enqueueTask,
  claimTask,
  settleTask,
  renewTaskLease,
} from './task-state.js';

function job(revision: string): DiagnosticRunTask {
  return {
    kind: 'diagnostic.rule',
    id: revision,
    revision,
    scopeKey: 'scope',
    projectId: 'project',
    conversationId: 'conversation',
    ruleIds: ['rule'],
    traceIds: [],
    origin: 'automatic',
    activityWatermark: 0,
    availableAt: 0,
    createdAt: 0,
    evidenceSnapshotRef: revision,
    evidenceSnapshotRevision: revision,
  };
}

function claim(state = createTaskState(job('first'), 3), now = 100, receipt = 'receipt') {
  const result = claimTask(state, { now, lockMs: 1_000, receipt });
  if (result.claim.state !== 'claimed' || !result.state) throw new Error('Expected claim');
  return { state: result.state, claim: result.claim };
}

describe('diagnostic task state', () => {
  it('coalesces pending and running replacements while deduplicating current/next', () => {
    const first = createTaskState(job('first'), 3);
    expect(enqueueTask(first, job('first'), 3).outcome).toEqual({ scheduled: false });
    const pending = enqueueTask(first, job('second'), 3);
    expect(pending.outcome.supersededJobs).toEqual([first.job]);
    const running = claim(pending.state);
    const next = enqueueTask(running.state, job('third'), 3);
    expect(next.state.job.revision).toBe('second');
    expect(next.state.nextJob?.revision).toBe('third');
    expect(enqueueTask(next.state, job('third'), 3).outcome.scheduled).toBe(false);
    const replaced = enqueueTask(next.state, job('fourth'), 3);
    expect(replaced.outcome.supersededJobs?.[0]?.revision).toBe('third');
    expect(settleTask(replaced.state, running.claim.receipt, { now: 101 })?.job.revision).toBe(
      'fourth',
    );
  });

  it('expedites the same pending revision on manual submission without duplicating execution', () => {
    const first = createTaskState({ ...job('first'), availableAt: 10_000 }, 3);
    const manual = { ...job('first'), origin: 'on_demand' as const, availableAt: 100 };
    const scheduled = enqueueTask(first, manual, 3);
    expect(scheduled.outcome.scheduled).toBe(true);
    expect(scheduled.state).toMatchObject({ job: manual, nextRunAt: 100, attempts: 0 });
    const acquired = claim(scheduled.state, 100);
    expect(enqueueTask(acquired.state, manual, 3).outcome.scheduled).toBe(false);
  });

  it('rejects old receipts after reclaiming the same revision and does not revive an expired lease', () => {
    const first = claim();
    const second = claim(first.state, 1_100, 'second');
    expect(second.claim.attempts).toBe(2);
    expect(settleTask(second.state, first.claim.receipt, { now: 1_101 })).toBe(second.state);
    expect(
      settleTask(second.state, first.claim.receipt, { now: 1_101, error: 'old failure' }),
    ).toBe(second.state);
    expect(
      renewTaskLease(second.state, first.claim.receipt, { now: 1_101, lockMs: 100 }),
    ).toBeNull();
    expect(
      renewTaskLease(first.state, first.claim.receipt, { now: 1_100, lockMs: 100 }),
    ).toBeNull();
  });

  it('keeps a renewed lease busy and honors availability at its exact boundary', () => {
    const first = claim();
    const renewed = renewTaskLease(first.state, first.claim.receipt, { now: 1_000, lockMs: 1_000 });
    expect(claimTask(renewed, { now: 1_100, lockMs: 1_000, receipt: 'new' }).claim.state).toBe(
      'busy',
    );
    const future = createTaskState({ ...job('future'), availableAt: 200 }, 3);
    expect(claimTask(future, { now: 199, lockMs: 1_000, receipt: 'a' }).claim).toEqual({
      state: 'deferred',
      availableAt: 200,
    });
    expect(claimTask(future, { now: 200, lockMs: 1_000, receipt: 'a' }).claim.state).toBe(
      'claimed',
    );
  });

  it('promotes next work on failure/lease expiry and fences the old revision', () => {
    const first = claim();
    const next = enqueueTask(first.state, job('next'), 3).state;
    expect(
      settleTask(next, first.claim.receipt, { now: 101, error: 'failed', retryable: false })?.job
        .revision,
    ).toBe('next');
    const recovered = claimTask(next, {
      now: 1_100,
      lockMs: 1_000,
      receipt: 'new',
      revision: 'first',
    });
    expect(recovered.claim.state).toBe('stale');
    expect(recovered.state?.job.revision).toBe('next');
  });

  it('retries actual executions, dead-letters exhaustion, and allows explicit redispatch', () => {
    const first = claim(createTaskState(job('first'), 1));
    const dead = settleTask(first.state, first.claim.receipt, { now: 101, error: 'failed' });
    expect(dead?.status).toBe('dead_letter');
    expect(enqueueTask(dead, first.state.job, 1).outcome.scheduled).toBe(true);
    const retry = claim();
    const pending = settleTask(retry.state, retry.claim.receipt, {
      now: 101,
      error: 'failed',
      retryDelayMs: 100,
    });
    expect(pending).toMatchObject({ status: 'pending', attempts: 1, nextRunAt: 201 });
    expect(settleTask(retry.state, retry.claim.receipt, { now: 101 })).toBeNull();
    const exhausted = claimTask(first.state, { now: 1_100, lockMs: 100, receipt: 'new' });
    expect(exhausted.state?.status).toBe('dead_letter');
    expect(exhausted.claim.state).toBe('stale');
  });
});
