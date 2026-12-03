import { describe, expect, it, vi } from 'vitest';
import { createDiagnosticsEnqueuers } from './enqueuers.js';
import type { DiagnosticRuleStore } from '@provon/diagnostics/rules/store';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';

describe('createDiagnosticsEnqueuers', () => {
  it('constructs and schedules without model, trace recorder or evidence loader dependencies', async () => {
    const dispatch = vi.fn(async () => ({ scheduled: true }));
    const refs = vi.fn(async () => []);
    const stores = {
      ensureProject: vi.fn(async () => undefined),
      listEnabledRules: vi.fn(async () => []),
    } as unknown as DiagnosticRuleStore;
    const { diagnosticRuleEnqueuer } = createDiagnosticsEnqueuers({
      analysisStores: { diagnosticRuleStore: stores },
      conversationEvidenceQueryService: {
        conversationRefsForTraces: refs,
      } as unknown as ConversationEvidenceQueryService,
      jobDispatcher: { dispatch },
    });
    expect(diagnosticRuleEnqueuer).toBeDefined();
    await expect(
      diagnosticRuleEnqueuer!.enqueueAutomaticRunsForTraces('project', { traceIds: ['trace'] }),
    ).resolves.toEqual({ matchedConversations: 0, runsCreated: 0 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not construct an enqueuer without a task dispatcher', () => {
    expect(createDiagnosticsEnqueuers({ analysisStores: {} })).toEqual({});
  });
});
