import { describe, expect, it, vi } from 'vitest';
import type { DiagnosticRunTask } from '@provon/api/diagnostics/tasks';
import { DiagnosticsCoordinator } from './coordinator.js';
import { DIAGNOSTIC_TASK_LOCK_MS } from '../../platform/diagnostic-tasks.js';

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
    activityWatermark: 100,
    availableAt: 100,
    createdAt: 100,
    evidenceSnapshotRef: revision,
    evidenceSnapshotRevision: revision,
  };
}

function rig() {
  const values = new Map<string, unknown>();
  let now = 100;
  const send = vi.fn(
    async (_job: DiagnosticRunTask, _options?: { delaySeconds?: number }) => undefined,
  );
  const setAlarm = vi.fn(async (_time: number) => undefined);
  const deleteAlarm = vi.fn(async () => undefined);
  const coordinator = new DiagnosticsCoordinator(
    {
      get: async <T>(key: string) => values.get(key) as T | undefined,
      put: async (key, value) => {
        values.set(key, value);
      },
      setAlarm,
      deleteAlarm,
    },
    { send },
    () => now,
  );
  return {
    coordinator,
    send,
    setAlarm,
    deleteAlarm,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('DiagnosticsCoordinator', () => {
  it('does not publish replacements while running and delivers the latest on completion', async () => {
    const { coordinator, send } = rig();
    await coordinator.schedule(job('first'));
    const first = await coordinator.claim('first');
    if (first.state !== 'claimed') throw new Error('Expected claim');
    send.mockClear();
    await coordinator.schedule(job('next'));
    expect(send).not.toHaveBeenCalled();
    await expect(coordinator.schedule(job('latest'))).resolves.toMatchObject({
      supersededJobs: [job('next')],
    });
    await coordinator.complete(first.receipt);
    expect(send).toHaveBeenCalledExactlyOnceWith(job('latest'), undefined);
    await expect(coordinator.claim('first')).resolves.toEqual({ state: 'stale' });
    await expect(coordinator.claim('latest')).resolves.toMatchObject({
      state: 'claimed',
      job: job('latest'),
    });
  });

  it('projects pending, running, superseded and failed state without clearing it', async () => {
    const { coordinator } = rig();
    expect(await coordinator.status('first')).toBeNull();
    await coordinator.schedule(job('first'));
    expect(await coordinator.status('first')).toEqual({ status: 'pending', error: null });
    const claim = await coordinator.claim('first');
    if (claim.state !== 'claimed') throw new Error('Expected claim');
    expect(await coordinator.status('first')).toEqual({ status: 'in_progress', error: null });
    expect(await coordinator.status('other')).toEqual({ status: 'superseded', error: null });
    await coordinator.fail(claim.receipt, 'provider failed', false);
    expect(await coordinator.status('first')).toEqual({
      status: 'failed',
      error: 'provider failed',
    });
  });

  it('keeps pending work recoverable when send fails, including promotion failure', async () => {
    const { coordinator, send, setAlarm } = rig();
    send.mockRejectedValueOnce(new Error('queue unavailable'));
    await expect(coordinator.schedule(job('first'))).rejects.toThrow('queue unavailable');
    expect(setAlarm).toHaveBeenCalled();
    await coordinator.alarm();
    const first = await coordinator.claim('first');
    if (first.state !== 'claimed') throw new Error('Expected claim');
    await coordinator.schedule(job('next'));
    send.mockRejectedValueOnce(new Error('promotion unavailable'));
    await expect(coordinator.complete(first.receipt)).rejects.toThrow('promotion unavailable');
    await coordinator.alarm();
    expect(send).toHaveBeenLastCalledWith(job('next'), undefined);
    await expect(coordinator.claim('next')).resolves.toMatchObject({ state: 'claimed' });
  });

  it('does not spend execution attempts on busy/deferred/stale messages', async () => {
    const { coordinator, advance } = rig();
    await coordinator.schedule({ ...job('first'), availableAt: 200 });
    await expect(coordinator.claim('first')).resolves.toEqual({
      state: 'deferred',
      availableAt: 200,
    });
    advance(100);
    const first = await coordinator.claim('first');
    expect(first).toMatchObject({ state: 'claimed', attempts: 1 });
    await expect(coordinator.claim('first')).resolves.toEqual({ state: 'busy' });
    await expect(coordinator.claim('unknown')).resolves.toEqual({ state: 'stale' });
    if (first.state !== 'claimed') throw new Error('Expected claim');
    await expect(coordinator.fail(first.receipt, 'failed', true)).resolves.toEqual({
      retrying: true,
      delaySeconds: 1,
    });
    advance(1_000);
    await expect(coordinator.claim('first')).resolves.toMatchObject({
      state: 'claimed',
      attempts: 2,
    });
  });

  it('recovers expired execution, promotes replacements, and ignores late completion', async () => {
    const { coordinator, advance, send } = rig();
    await coordinator.schedule(job('first'));
    const first = await coordinator.claim('first');
    if (first.state !== 'claimed') throw new Error('Expected claim');
    await coordinator.schedule(job('next'));
    advance(DIAGNOSTIC_TASK_LOCK_MS);
    await coordinator.alarm();
    expect(send).toHaveBeenLastCalledWith(job('next'), undefined);
    const next = await coordinator.claim('next');
    if (next.state !== 'claimed') throw new Error('Expected claim');
    await coordinator.complete(first.receipt);
    await expect(coordinator.claim('next')).resolves.toEqual({ state: 'busy' });
    await expect(coordinator.renew(next.receipt)).resolves.toBe(true);
    await coordinator.complete(next.receipt);
    await expect(coordinator.claim('next')).resolves.toEqual({ state: 'stale' });
  });

  it('delivers next backfill/revision on failure rather than retrying the old message', async () => {
    const { coordinator, send } = rig();
    await coordinator.schedule(job('first'));
    const first = await coordinator.claim('first');
    if (first.state !== 'claimed') throw new Error('Expected claim');
    await coordinator.schedule(job('next'));
    await expect(coordinator.fail(first.receipt, 'failed', false)).resolves.toEqual({
      retrying: false,
      delaySeconds: 0,
    });
    expect(send).toHaveBeenLastCalledWith(job('next'), undefined);
  });
});
