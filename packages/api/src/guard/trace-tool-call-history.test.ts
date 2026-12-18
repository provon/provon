import { describe, expect, it, vi } from 'vitest';
import { emptyConversationGenAiSemantics } from '@provon/observability/conversation/trajectory';
import type {
  ConversationTrajectoryEvent,
  ConversationTrajectoryEvidence,
} from '@provon/observability/conversation/trajectory';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';
import { mergeIncrementalConversation } from './incremental-conversation.js';
import {
  TraceBackedToolCallHistoryReader,
  trajectoryEvidenceToToolCallConversation,
} from './trace-tool-call-history.js';

const PROJECT_ID = 'project_1';
const CONVERSATION_ID = 'conv_1';

function genAi(
  overrides: Partial<ConversationTrajectoryEvent['genAi']> = {},
): ConversationTrajectoryEvent['genAi'] {
  return { ...emptyConversationGenAiSemantics(), ...overrides };
}

function trajectoryEvent(
  overrides: Partial<ConversationTrajectoryEvent> = {},
): ConversationTrajectoryEvent {
  return {
    id: 'event_1',
    parentId: null,
    sequence: 0,
    kind: 'span',
    status: 'ok',
    title: 'span',
    source: { kind: 'span', traceId: 'trace_1', spanId: 'span_1', parentSpanId: null },
    time: { startMs: 1_000, endMs: 1_001 },
    genAi: genAi(),
    mcp: null,
    content: { role: null, text: null, blocks: [] },
    metadata: {},
    ...overrides,
  };
}

function userMessageEvent(sequence: number, text: string, id = `user_${sequence}`) {
  return trajectoryEvent({
    id,
    sequence,
    kind: 'input_message',
    title: 'user message',
    content: { role: 'user', text, blocks: [] },
  });
}

function assistantMessageEvent(sequence: number, text: string, id = `assistant_${sequence}`) {
  return trajectoryEvent({
    id,
    sequence,
    kind: 'output_message',
    title: 'assistant message',
    content: { role: 'assistant', text, blocks: [] },
  });
}

function toolSpanEvent(
  sequence: number,
  overrides: Partial<ConversationTrajectoryEvent> & {
    tool?: Partial<ConversationTrajectoryEvent['genAi']['tool']>;
  } = {},
) {
  const { tool, ...rest } = overrides;
  return trajectoryEvent({
    id: `tool_${sequence}`,
    sequence,
    kind: 'span',
    title: 'Bash',
    genAi: genAi({
      spanType: 'execute_tool',
      operationName: 'execute_tool',
      tool: {
        name: 'Bash',
        callId: `call_${sequence}`,
        description: null,
        type: null,
        callArguments: null,
        callResult: null,
        ...tool,
      },
    }),
    ...rest,
  });
}

function trajectory(
  events: readonly ConversationTrajectoryEvent[],
  coverageOverrides: Partial<ConversationTrajectoryEvidence['coverage']> = {},
): ConversationTrajectoryEvidence {
  return {
    version: 'conversation-trajectory-v2',
    conversationId: CONVERSATION_ID,
    traceIds: ['trace_1'],
    rootEventIds: [],
    startedAt: 1_000,
    finishedAt: 2_000,
    events,
    goal: null,
    terminal: { state: 'completed', finalAnswer: null },
    feedback: [],
    coverage: {
      sampledEventCount: events.length,
      totalEventCount: events.length,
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
      ...coverageOverrides,
    },
    totals: { traceCount: 1, totalCostUsd: 0, inputTokens: 0, outputTokens: 0 },
    metadata: {},
  };
}

function evidenceService(
  evidence: ConversationTrajectoryEvidence | null,
  activity: unknown = {
    conversationId: CONVERSATION_ID,
    firstActivityAt: 1_000,
    lastActivityAt: 2_000,
    traceCount: 1,
    sampleTraceIds: ['trace_1'],
  },
): Pick<
  ConversationEvidenceQueryService,
  'conversationActivity' | 'conversationTrajectoryEvidence'
> & {
  conversationActivity: ReturnType<typeof vi.fn>;
  conversationTrajectoryEvidence: ReturnType<typeof vi.fn>;
} {
  return {
    conversationActivity: vi.fn(async () => activity),
    conversationTrajectoryEvidence: vi.fn(async () => (evidence ? [evidence] : [])),
  };
}

describe('trajectoryEvidenceToToolCallConversation', () => {
  it('maps user, assistant, tool call and tool result events in sequence order', () => {
    const evidence = trajectory([
      // Deliberately shuffled to prove the mapper sorts by sequence.
      toolSpanEvent(4, {
        id: 'tool_result_4',
        tool: { callId: 'call_1', callResult: { output: 'ok' } },
      }),
      assistantMessageEvent(2, 'Running the command.'),
      userMessageEvent(1, 'List files.'),
      toolSpanEvent(3, {
        id: 'tool_call_3',
        tool: { callId: 'call_1', callArguments: { command: 'ls' }, callResult: null },
      }),
    ]);

    const conversation = trajectoryEvidenceToToolCallConversation(evidence);

    expect(conversation).not.toBeNull();
    expect(conversation?.transcript).toEqual([
      { kind: 'user', source: 'unknown', text: 'List files.' },
      { kind: 'assistant', text: 'Running the command.' },
      {
        kind: 'tool_call',
        callId: 'call_1',
        name: 'Bash',
        arguments: { command: 'ls' },
      },
      {
        kind: 'tool_output',
        callId: 'call_1',
        name: 'Bash',
        text: JSON.stringify({ output: 'ok' }),
      },
    ]);
    expect(conversation?.retainedUserInstructions).toEqual([]);
    expect(conversation?.isCompacted).toBe(false);
    expect(conversation?.transcriptTruncated).toBe(false);
  });

  it('never promotes trace-derived user entries to root_user', () => {
    const conversation = trajectoryEvidenceToToolCallConversation(
      trajectory([userMessageEvent(1, 'Run it')]),
    );
    expect(conversation?.transcript[0]).toMatchObject({ kind: 'user', source: 'unknown' });
  });

  it('maps a failed tool result with isError from event status', () => {
    const conversation = trajectoryEvidenceToToolCallConversation(
      trajectory([
        toolSpanEvent(1, {
          status: 'error',
          genAi: genAi({
            spanType: 'execute_tool',
            errorType: 'tool_error',
            tool: {
              name: 'Bash',
              callId: 'call_err',
              callArguments: { command: 'boom' },
              callResult: 'permission denied',
            },
          }),
        }),
      ]),
    );
    expect(conversation?.transcript).toContainEqual({
      kind: 'tool_output',
      callId: 'call_err',
      name: 'Bash',
      text: 'permission denied',
      isError: true,
    });
  });

  it('maps separate call and result spans and keeps their call ids', () => {
    const evidence = trajectory([
      toolSpanEvent(1, { id: 'call-span', tool: { callId: 'c1', callArguments: { x: 1 } } }),
      toolSpanEvent(2, {
        id: 'result-span',
        title: 'Bash',
        tool: { callId: 'c1', callResult: 'done' },
      }),
    ]);
    const conversation = trajectoryEvidenceToToolCallConversation(evidence);
    expect(conversation?.transcript).toEqual([
      { kind: 'tool_call', callId: 'c1', name: 'Bash', arguments: { x: 1 } },
      { kind: 'tool_output', callId: 'c1', name: 'Bash', text: 'done' },
    ]);
  });

  it('falls back to a stable server-derived call id when the trace lacks one', () => {
    const conversation = trajectoryEvidenceToToolCallConversation(
      trajectory([toolSpanEvent(1, { tool: { callId: null, callResult: 'ok' } })]),
    );
    expect(conversation?.transcript[0]).toMatchObject({
      kind: 'tool_output',
      callId: 'trace:tool_1',
    });
  });

  it('skips system messages and unpaired tool-role messages without a call id', () => {
    const conversation = trajectoryEvidenceToToolCallConversation(
      trajectory([
        trajectoryEvent({
          id: 'sys',
          sequence: 0,
          kind: 'input_message',
          content: { role: 'system', text: 'You are helpful.', blocks: [] },
        }),
        trajectoryEvent({
          id: 'tool-msg',
          sequence: 1,
          kind: 'input_message',
          content: { role: 'tool', text: 'result without id', blocks: [] },
        }),
        userMessageEvent(2, 'hello'),
      ]),
    );

    expect(conversation?.transcript).toEqual([{ kind: 'user', source: 'unknown', text: 'hello' }]);
  });

  it('returns null when no event maps to a transcript entry', () => {
    expect(
      trajectoryEvidenceToToolCallConversation(
        trajectory([
          trajectoryEvent({
            id: 'sys',
            sequence: 0,
            kind: 'input_message',
            content: { role: 'system', text: 'system only', blocks: [] },
          }),
        ]),
      ),
    ).toBeNull();
    expect(trajectoryEvidenceToToolCallConversation(trajectory([]))).toBeNull();
  });

  it('marks truncation when trajectory coverage omitted spans', () => {
    const conversation = trajectoryEvidenceToToolCallConversation(
      trajectory([userMessageEvent(1, 'hi')], { omittedEventCount: 3 }),
    );
    expect(conversation?.transcriptTruncated).toBe(true);
  });

  it('keeps only the newest 32 entries and reports the window cut', () => {
    const events = Array.from({ length: 40 }, (_, index) =>
      userMessageEvent(index, `message ${index}`),
    );
    const conversation = trajectoryEvidenceToToolCallConversation(trajectory(events));
    expect(conversation?.transcript).toHaveLength(32);
    expect(conversation?.transcript[0]).toMatchObject({ text: 'message 8' });
    expect(conversation?.transcript.at(-1)).toMatchObject({ text: 'message 39' });
    expect(conversation?.transcriptTruncated).toBe(true);
  });

  it('caps oversized messages and tool outputs to the envelope limits', () => {
    const longUser = 'u'.repeat(5_000);
    const longOutput = 'o'.repeat(5_000);
    const conversation = trajectoryEvidenceToToolCallConversation(
      trajectory([
        userMessageEvent(1, longUser),
        toolSpanEvent(2, { tool: { callId: 'c1', callResult: longOutput } }),
      ]),
    );
    const userEntry = conversation?.transcript[0];
    const outputEntry = conversation?.transcript.find((e) => e.kind === 'tool_output');
    expect(userEntry?.kind === 'user' && userEntry.text).toHaveLength(4_000);
    expect(userEntry?.kind === 'user' && userEntry.text).toBe(longUser.slice(-4_000));
    expect(outputEntry?.kind === 'tool_output' && outputEntry.text).toHaveLength(1_000);
  });
});

describe('TraceBackedToolCallHistoryReader', () => {
  it('reads activity then trajectory and maps the conversation', async () => {
    const evidence = trajectory([userMessageEvent(1, 'From trace')]);
    const service = evidenceService(evidence);
    const reader = new TraceBackedToolCallHistoryReader(service);

    const conversation = await reader.read(PROJECT_ID, CONVERSATION_ID);

    expect(service.conversationActivity).toHaveBeenCalledWith(PROJECT_ID, CONVERSATION_ID);
    expect(service.conversationTrajectoryEvidence).toHaveBeenCalledWith(
      PROJECT_ID,
      expect.objectContaining({ conversationIds: [CONVERSATION_ID] }),
    );
    expect(conversation?.transcript).toEqual([
      { kind: 'user', source: 'unknown', text: 'From trace' },
    ]);
  });

  it('returns null when the conversation has no activity', async () => {
    const service = evidenceService(null, null);
    const reader = new TraceBackedToolCallHistoryReader(service);
    await expect(reader.read(PROJECT_ID, CONVERSATION_ID)).resolves.toBeNull();
    expect(service.conversationTrajectoryEvidence).not.toHaveBeenCalled();
  });

  it('returns null when the trajectory query yields no evidence', async () => {
    const service = evidenceService(null);
    const reader = new TraceBackedToolCallHistoryReader(service);
    await expect(reader.read(PROJECT_ID, CONVERSATION_ID)).resolves.toBeNull();
  });

  it('returns null for blank ids without touching the service', async () => {
    const service = evidenceService(trajectory([userMessageEvent(1, 'x')]));
    const reader = new TraceBackedToolCallHistoryReader(service);
    await expect(reader.read('  ', CONVERSATION_ID)).resolves.toBeNull();
    await expect(reader.read(PROJECT_ID, '  ')).resolves.toBeNull();
    expect(service.conversationActivity).not.toHaveBeenCalled();
  });

  it('degrades to null when the evidence service throws', async () => {
    const service = {
      conversationActivity: vi.fn(async () => {
        throw new Error('warehouse unavailable');
      }),
      conversationTrajectoryEvidence: vi.fn(),
    };
    const reader = new TraceBackedToolCallHistoryReader(service);
    await expect(reader.read(PROJECT_ID, CONVERSATION_ID)).resolves.toBeNull();
  });

  it('merges with the request delta and de-duplicates shared call ids', async () => {
    const stored = trajectory([
      userMessageEvent(1, 'Trace instruction'),
      toolSpanEvent(2, { tool: { callId: 'call_shared', callArguments: { cmd: 'ls' } } }),
      toolSpanEvent(3, { tool: { callId: 'call_shared', callResult: 'trace output' } }),
    ]);
    const reader = new TraceBackedToolCallHistoryReader(evidenceService(stored));
    const history = await reader.read(PROJECT_ID, CONVERSATION_ID);
    expect(history).not.toBeNull();

    const merged = mergeIncrementalConversation({
      stored: history,
      delta: [
        { id: 'new_msg', kind: 'user', source: 'root_user', text: 'Now delete it.' },
        { kind: 'tool_call', callId: 'call_shared', name: 'Bash', arguments: { cmd: 'ls' } },
      ],
    });

    expect(merged.transcript).toHaveLength(4);
    expect(merged.transcript[0]).toMatchObject({ kind: 'user', source: 'unknown' });
    expect(merged.transcript.at(-1)).toMatchObject({
      kind: 'user',
      source: 'root_user',
      text: 'Now delete it.',
    });
    expect(
      merged.transcript.filter(
        (entry) => entry.kind === 'tool_call' && entry.callId === 'call_shared',
      ),
    ).toHaveLength(1);
  });
});
