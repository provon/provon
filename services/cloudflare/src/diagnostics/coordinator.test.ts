import { env } from 'cloudflare:workers';
import { evictDurableObject, runInDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { DiagnosticRunTask } from '@provon/api/diagnostics/tasks';
import type { DiagnosticTaskState } from '@provon/api/diagnostics/task-state';

function job(scopeKey: string, revision: string): DiagnosticRunTask {
  return {
    kind: 'diagnostic.rule',
    id: `${scopeKey}:${revision}`,
    revision,
    scopeKey,
    projectId: 'project',
    conversationId: 'conversation',
    ruleIds: ['rule'],
    traceIds: [],
    origin: 'automatic',
    activityWatermark: 1,
    availableAt: 1,
    createdAt: 1,
    evidenceSnapshotRef: revision,
    evidenceSnapshotRevision: revision,
  };
}

describe('Diagnostics Durable Object in workerd', () => {
  it('serializes concurrent dispatch/claim RPC and preserves the latest replacement across eviction', async () => {
    const stub = env.PROVON_DIAGNOSTICS_COORDINATOR.getByName('concurrent');
    const first = job('concurrent', 'first');
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => stub.schedule(first)));
    expect(outcomes.filter((outcome) => outcome.scheduled)).toHaveLength(1);
    const claims = await Promise.all(Array.from({ length: 8 }, () => stub.claim(first.revision)));
    const acquired = claims.filter((claim) => claim.state === 'claimed');
    expect(acquired).toHaveLength(1);
    const claim = acquired[0]!;
    if (claim.state !== 'claimed') throw new Error('Expected claim');
    await stub.schedule(job('concurrent', 'next'));
    await stub.schedule(job('concurrent', 'latest'));
    await evictDurableObject(stub);
    await stub.complete(claim.receipt);
    const next = await stub.claim('latest');
    expect(next).toMatchObject({ state: 'claimed', job: job('concurrent', 'latest'), attempts: 1 });
    if (next.state !== 'claimed') throw new Error('Expected claim');
    await stub.complete(next.receipt);
    expect(await stub.claim('latest')).toEqual({ state: 'stale' });
    await runInDurableObject(stub, async (_instance, ctx) => {
      expect(await ctx.storage.getAlarm()).toBeNull();
    });
  });

  it('uses the real alarm to recover abandoned work and fences the expired owner', async () => {
    const stub = env.PROVON_DIAGNOSTICS_COORDINATOR.getByName('alarm');
    await stub.schedule(job('alarm', 'first'));
    const first = await stub.claim('first');
    if (first.state !== 'claimed') throw new Error('Expected claim');
    await stub.schedule(job('alarm', 'next'));
    await runInDurableObject(stub, async (_instance, ctx) => {
      const state = await ctx.storage.get<DiagnosticTaskState>('coordination');
      if (!state) throw new Error('Expected persisted state');
      await ctx.storage.put('coordination', { ...state, lockedUntil: Date.now() - 1 });
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const next = await stub.claim('next');
    if (next.state !== 'claimed') throw new Error('Expected claim');
    await stub.complete(first.receipt);
    expect(await stub.claim('next')).toEqual({ state: 'busy' });
    expect(await stub.renew(next.receipt)).toBe(true);
    await stub.complete(next.receipt);
  });
});
