import { describe, expect, it, vi } from 'vitest';
import { createChecksEnqueuers } from './enqueuers.js';
import type { CheckRuleStore } from '@provon/checks/rules/store';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';

describe('createChecksEnqueuers', () => {
  it('constructs and schedules without model, trace recorder or evidence loader dependencies', async () => {
    const dispatch = vi.fn(async () => ({ scheduled: true }));
    const refs = vi.fn(async () => []);
    const stores = {
      ensureProject: vi.fn(async () => undefined),
      listEnabledRules: vi.fn(async () => []),
    } as unknown as CheckRuleStore;
    const { checkRuleEnqueuer } = createChecksEnqueuers({
      analysisStores: { checkRuleStore: stores },
      conversationEvidenceQueryService: {
        conversationRefsForTraces: refs,
      } as unknown as ConversationEvidenceQueryService,
      jobDispatcher: { dispatch },
    });
    expect(checkRuleEnqueuer).toBeDefined();
    await expect(
      checkRuleEnqueuer!.enqueueAutomaticRunsForTraces('project', { traceIds: ['trace'] }),
    ).resolves.toEqual({ matchedConversations: 0, runsCreated: 0 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not construct an enqueuer without a task dispatcher', () => {
    expect(createChecksEnqueuers({ analysisStores: {} })).toEqual({});
  });
});
