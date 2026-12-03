import { describe, expect, it, vi } from 'vitest';
import { scheduleDiagnosticConversations, scanDiagnosticBackfillPage } from './scheduling.js';
describe('scheduleDiagnosticConversations', () => {
  it('batches trace refs and coalesces a conversation before enqueueing', async () => {
    const conversationRefsForTraces = vi
      .fn()
      .mockResolvedValueOnce([
        { traceId: 'trace-1', conversationId: 'conv-1', startedAt: 1, lastActivityAt: 10 },
      ])
      .mockResolvedValueOnce([
        { traceId: 'trace-201', conversationId: 'conv-1', startedAt: 2, lastActivityAt: 20 },
      ]);
    const enqueue = vi.fn(async () => ({ created: true }));
    await expect(
      scheduleDiagnosticConversations({
        activity: { conversationRefsForTraces },
        projectId: 'project',
        traceIds: Array.from({ length: 201 }, (_, i) => `trace-${i + 1}`),
        inactivityDelayMs: 30,
        now: 5,
        enqueue,
      }),
    ).resolves.toEqual({ matchedConversations: 1, runsCreated: 1 });
    expect(conversationRefsForTraces).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        lastActivityAt: 20,
        traceIds: ['trace-1', 'trace-201'],
        availableAt: 50,
        now: 5,
      }),
    );
  });
  it('does not scan or enqueue an empty trace list', async () => {
    const conversationRefsForTraces = vi.fn();
    const enqueue = vi.fn();
    await expect(
      scheduleDiagnosticConversations({
        activity: { conversationRefsForTraces },
        projectId: 'project',
        traceIds: [],
        inactivityDelayMs: 30,
        enqueue,
      }),
    ).resolves.toEqual({ matchedConversations: 0, runsCreated: 0 });
    expect(conversationRefsForTraces).not.toHaveBeenCalled();
  });
});
describe('scanDiagnosticBackfillPage', () => {
  it('scans a bounded page and preserves continuation and budget semantics', async () => {
    const listConversationActivities = vi.fn(async () => ({
      items: [
        {
          conversationId: 'conv-1',
          firstActivityAt: 1,
          lastActivityAt: 20,
          traceCount: 1,
          sampleTraceIds: ['trace-1'],
        },
      ],
      nextCursor: { lastActivityAt: 20, conversationId: 'conv-1' },
    }));
    const enqueue = vi.fn(async () => ({ created: true }));
    await expect(
      scanDiagnosticBackfillPage({
        activity: { listConversationActivities },
        projectId: 'project',
        window: { startMs: 0, endMs: 100 },
        remainingConversations: 1,
        now: 30,
        enqueue,
      }),
    ).resolves.toEqual({
      scannedConversations: 1,
      runsCreated: 1,
      nextCursor: { lastActivityAt: 20, conversationId: 'conv-1' },
      completionReason: 'budget_exhausted',
    });
    expect(listConversationActivities).toHaveBeenCalledWith(
      'project',
      { startMs: 0, endMs: 100 },
      { cursor: null, limit: 1 },
    );
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ availableAt: 30, now: 30 }));
  });
  it('stops without a query when the budget is exhausted', async () => {
    const listConversationActivities = vi.fn();
    await expect(
      scanDiagnosticBackfillPage({
        activity: { listConversationActivities },
        projectId: 'project',
        window: { startMs: 0, endMs: 100 },
        remainingConversations: 0,
        now: 30,
        enqueue: vi.fn(),
      }),
    ).resolves.toMatchObject({ completionReason: 'budget_exhausted', runsCreated: 0 });
    expect(listConversationActivities).not.toHaveBeenCalled();
  });
});
