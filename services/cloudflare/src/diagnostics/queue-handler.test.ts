import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewayInvokeError } from '@provon/api/gateway/invoke-error';
import type { DiagnosticRunTask, DiagnosticBackfillTask } from '@provon/api/diagnostics/tasks';
import { queueBatch, queueMessage } from '../platform/queues/__mocks__/queue-message.js';
import { DIAGNOSTIC_TASK_LOCK_MS } from '../platform/diagnostic-tasks.js';
import { handleDiagnosticsQueue, type DiagnosticsQueueRuntime } from './queue-handler.js';

const job: DiagnosticRunTask = {
  kind: 'diagnostic.rule',
  id: 'job',
  scopeKey: 'scope',
  revision: 'revision',
  projectId: 'project',
  conversationId: 'conversation',
  ruleIds: ['rule'],
  traceIds: [],
  origin: 'automatic',
  availableAt: 1,
  createdAt: 1,
  activityWatermark: 1,
  evidenceSnapshotRef: 'snapshot',
  evidenceSnapshotRevision: 'revision',
};
const receipt = { scopeKey: job.scopeKey, revision: job.revision, receipt: 'receipt' };
const backfill: DiagnosticBackfillTask = {
  kind: 'diagnostic.backfill',
  id: 'backfill',
  scopeKey: 'backfill-scope',
  revision: 'page-1',
  projectId: 'project',
  backfillId: 'backfill',
  ruleId: 'rule',
  window: { startMs: 1, endMs: 100 },
  cursor: null,
  maxConversations: 100,
  scannedConversations: 0,
  runsCreated: 0,
  page: 0,
  availableAt: 1,
  createdAt: 1,
};

function runtime() {
  return {
    tasks: {
      claim: vi
        .fn<DiagnosticsQueueRuntime['tasks']['claim']>()
        .mockResolvedValue({ state: 'claimed', job, attempts: 2, maxAttempts: 11, receipt }),
      complete: vi.fn(async () => undefined),
      renew: vi.fn(async () => true),
      fail: vi.fn(async () => ({ retrying: false, delaySeconds: 0 })),
    },
    diagnosticRuleService: {
      processJob: vi.fn(async () => undefined),
      processBackfillPage: vi.fn(async () => undefined),
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('handleDiagnosticsQueue', () => {
  it('uses execution attempts from the task state and settles before ack', async () => {
    const r = runtime();
    const message = queueMessage(job);
    await handleDiagnosticsQueue(queueBatch('analysis', [message]), r);
    expect(r.diagnosticRuleService.processJob).toHaveBeenCalledWith(job, 2);
    expect(r.tasks.complete).toHaveBeenCalledWith(receipt);
    expect(r.tasks.complete.mock.invocationCallOrder[0]).toBeLessThan(
      message.ack.mock.invocationCallOrder[0]!,
    );
    expect(message.ack).toHaveBeenCalledOnce();
  });

  it.each(['busy', 'stale', 'deferred'] as const)(
    'acks %s without burning queue retries',
    async (state) => {
      const r = runtime();
      r.tasks.claim.mockResolvedValue(
        state === 'deferred' ? { state, availableAt: Date.now() + 1000 } : { state },
      );
      const message = queueMessage(job);
      await handleDiagnosticsQueue(queueBatch('analysis', [message]), r);
      expect(message.ack).toHaveBeenCalledOnce();
      expect(message.retry).not.toHaveBeenCalled();
      expect(r.diagnosticRuleService.processJob).not.toHaveBeenCalled();
    },
  );

  it('acks invalid messages without claiming or retrying them', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = runtime();
    const message = queueMessage({ kind: 'unknown' });
    await handleDiagnosticsQueue(queueBatch('analysis', [message]), r);
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    expect(r.tasks.claim).not.toHaveBeenCalled();
  });

  it('acks nonretryable failures and retries actual execution failures by coordinator policy', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = runtime();
    r.diagnosticRuleService.processJob.mockRejectedValueOnce(
      new GatewayInvokeError('UPSTREAM_NOT_CONFIGURED', 'no upstream', 404),
    );
    const first = queueMessage(job);
    await handleDiagnosticsQueue(queueBatch('analysis', [first]), r);
    expect(r.tasks.fail).toHaveBeenCalledWith(receipt, 'no upstream', false);
    expect(first.ack).toHaveBeenCalledOnce();
    r.diagnosticRuleService.processJob.mockRejectedValueOnce(new Error('model failed'));
    r.tasks.fail.mockResolvedValueOnce({ retrying: true, delaySeconds: 2 });
    const retry = queueMessage(job);
    await handleDiagnosticsQueue(queueBatch('analysis', [retry]), r);
    expect(retry.retry).toHaveBeenCalledWith({ delaySeconds: 2 });
    expect(retry.ack).not.toHaveBeenCalled();
  });

  it('does not release a successful job as execution failure when settlement fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = runtime();
    r.tasks.complete.mockRejectedValueOnce(new Error('RPC unavailable'));
    const message = queueMessage(job);
    await handleDiagnosticsQueue(queueBatch('analysis', [message]), r);
    expect(r.tasks.fail).not.toHaveBeenCalled();
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
  });

  it('does not settle a job after losing its lease and stops the renewal timer', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = runtime();
    r.tasks.renew.mockResolvedValueOnce(false);
    let finish!: () => void;
    r.diagnosticRuleService.processJob.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const message = queueMessage(job);
    const running = handleDiagnosticsQueue(queueBatch('analysis', [message]), r);
    await vi.advanceTimersByTimeAsync(DIAGNOSTIC_TASK_LOCK_MS / 3 + 1);
    finish();
    await running;
    expect(r.tasks.complete).not.toHaveBeenCalled();
    expect(r.tasks.fail).not.toHaveBeenCalled();
    expect(message.ack).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('processes independent messages concurrently within a batch', async () => {
    const jobA = { ...job, id: 'job-a', scopeKey: 'scope-a', revision: 'rev-a' };
    const jobB = { ...job, id: 'job-b', scopeKey: 'scope-b', revision: 'rev-b' };
    const receiptA = { scopeKey: 'scope-a', revision: 'rev-a', receipt: 'receipt-a' };
    const receiptB = { scopeKey: 'scope-b', revision: 'rev-b', receipt: 'receipt-b' };
    const r = runtime();
    r.tasks.claim.mockImplementation(async (claimedJob) =>
      claimedJob.scopeKey === 'scope-a'
        ? { state: 'claimed', job: jobA, attempts: 1, maxAttempts: 11, receipt: receiptA }
        : { state: 'claimed', job: jobB, attempts: 1, maxAttempts: 11, receipt: receiptB },
    );
    let releaseA!: () => void;
    r.diagnosticRuleService.processJob.mockImplementation(async (pendingJob) => {
      if (pendingJob.scopeKey === 'scope-a') {
        await new Promise<void>((resolve) => {
          releaseA = resolve;
        });
      }
    });
    const messageA = queueMessage(jobA);
    const messageB = queueMessage(jobB);
    const running = handleDiagnosticsQueue(queueBatch('analysis', [messageA, messageB]), r);

    // B settles while A is still blocked in model execution.
    await vi.waitFor(() => expect(messageB.ack).toHaveBeenCalledOnce());
    expect(messageA.ack).not.toHaveBeenCalled();
    expect(r.tasks.complete).toHaveBeenCalledWith(receiptB);

    releaseA();
    await running;
    expect(r.tasks.complete).toHaveBeenCalledWith(receiptA);
    expect(messageA.ack).toHaveBeenCalledOnce();
  });

  it('routes a backfill page and renews a long execution lease', async () => {
    vi.useFakeTimers();
    const r = runtime();
    r.tasks.claim.mockResolvedValueOnce({
      state: 'claimed',
      job: backfill,
      attempts: 1,
      maxAttempts: 11,
      receipt,
    });
    let finish!: () => void;
    r.diagnosticRuleService.processBackfillPage.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const message = queueMessage(backfill);
    const running = handleDiagnosticsQueue(queueBatch('analysis', [message]), r);
    await vi.advanceTimersByTimeAsync(DIAGNOSTIC_TASK_LOCK_MS / 3 + 1);
    expect(r.tasks.renew).toHaveBeenCalledWith(receipt);
    finish();
    await running;
    expect(message.ack).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
