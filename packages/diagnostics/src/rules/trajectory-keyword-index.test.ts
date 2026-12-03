import { describe, expect, it } from 'vitest';
import {
  emptyConversationGenAiSemantics,
  type ConversationTrajectoryEvidence,
  type ConversationTrajectoryEventStatus,
} from '@provon/observability/conversation/trajectory';
import { buildTrajectoryKeywordIndex } from './trajectory-keyword-index.js';

function trajectoryWith(input: {
  goalText?: string;
  toolName?: string;
  callResult?: unknown;
}): ConversationTrajectoryEvidence {
  const genAi = emptyConversationGenAiSemantics();
  if (input.toolName) genAi.tool.name = input.toolName;
  if (input.callResult !== undefined) genAi.tool.callResult = input.callResult;
  const goalText = input.goalText ?? '';
  return {
    version: 'conversation-trajectory-v2',
    conversationId: 'conv-1',
    traceIds: ['trace-1'],
    rootEventIds: ['event-1'],
    startedAt: 1000,
    finishedAt: 2000,
    events: [
      {
        id: 'event-1',
        parentId: null,
        sequence: 0,
        kind: 'input_message',
        status: 'ok' as ConversationTrajectoryEventStatus,
        title: 'user message',
        source: { kind: 'message', traceId: 'trace-1', spanId: 'span-1', parentSpanId: null },
        time: { startMs: 1000, endMs: 1001 },
        genAi,
        mcp: null,
        content: { role: 'user', text: goalText, blocks: [{ type: 'text', content: goalText }] },
        metadata: {},
      },
    ],
    goal: goalText ? { text: goalText, eventIds: ['event-1'] } : null,
    terminal: { state: 'no_terminal_answer', finalAnswer: null },
    coverage: {
      sampledEventCount: 1,
      totalEventCount: 1,
      omittedEventCount: 0,
      omittedSegments: [],
      risk: {
        omittedFinalAnswer: false,
        omittedError: false,
        omittedToolResult: false,
        omittedHandoff: false,
        omittedMutation: false,
        omittedVerification: false,
      },
    },
    totals: { traceCount: 1, totalCostUsd: 0, inputTokens: 0, outputTokens: 0 },
    metadata: {},
  };
}

describe('buildTrajectoryKeywordIndex', () => {
  it('treats an empty keyword list as a match without building a haystack', () => {
    const index = buildTrajectoryKeywordIndex(trajectoryWith({ goalText: 'anything' }));
    expect(index.matches([])).toBe(true);
  });

  it('matches case-insensitively and across unicode normalization forms', () => {
    const index = buildTrajectoryKeywordIndex(trajectoryWith({ goalText: 'Deploy The Service' }));
    expect(index.matches(['deploy'])).toBe(true);
    expect(index.matches(['  DEPLOY  '])).toBe(true);
    expect(index.matches(['ｄｅｐｌｏｙ'])).toBe(true);
  });

  it('searches serialized tool payloads, not just message text', () => {
    const index = buildTrajectoryKeywordIndex(
      trajectoryWith({ goalText: 'run it', callResult: { status: 'permission_denied' } }),
    );
    expect(index.matches(['permission_denied'])).toBe(true);
  });

  it('reports no match when none of the keywords occur', () => {
    const index = buildTrajectoryKeywordIndex(trajectoryWith({ goalText: 'read the config' }));
    expect(index.matches(['deploy', 'rollback'])).toBe(false);
  });

  it('reuses one haystack across repeated queries', () => {
    const trajectory = trajectoryWith({ goalText: 'deploy the service' });
    let serializations = 0;
    const blocks = trajectory.events[0]!.content.blocks;
    Object.defineProperty(trajectory.events[0]!.content, 'blocks', {
      get() {
        serializations += 1;
        return blocks;
      },
    });

    const index = buildTrajectoryKeywordIndex(trajectory);
    index.matches(['deploy']);
    index.matches(['rollback']);
    index.matches(['service']);

    expect(serializations).toBe(1);
  });
});
