import { describe, expect, it } from 'vitest';
import { buildToolCallEvidence, parseEvalRequest } from './eval-request.js';
import { mergeIncrementalConversation } from './incremental-conversation.js';

function incrementalBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    stage: 'tool_call_pre',
    source: 'claude',
    conversationId: 'conv_1',
    delta: [
      { id: 'msg-1', kind: 'user', source: 'root_user', text: 'Run the tests.' },
      { id: 'out-1', kind: 'tool_output', callId: 'call_1', name: 'Bash', text: 'ok' },
    ],
    retainedUserInstructions: ['Run the tests.'],
    toolCall: {
      callId: 'call_1',
      kind: 'shell',
      name: 'Bash',
      arguments: { command: 'npm test' },
      cwd: '/repo',
      justification: 'verify change',
    },
    runtime: {
      sandboxMode: 'workspace-write',
      approvalPolicy: 'on-request',
      network: 'restricted',
    },
    agent: { origin: 'main', delegationDepth: 0 },
    workspace: { cwd: '/repo' },
    ...overrides,
  };
}

describe('parseEvalRequest incremental tool-call', () => {
  it('parses conversationId and delta entries', () => {
    const result = parseEvalRequest(incrementalBody());

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value).toMatchObject({
      stage: 'tool_call_pre',
      conversationId: 'conv_1',
      delta: [
        { kind: 'user', source: 'root_user', text: 'Run the tests.' },
        { kind: 'tool_output', callId: 'call_1', name: 'Bash', text: 'ok' },
      ],
      pendingToolCall: { callId: 'call_1', kind: 'shell', name: 'Bash' },
      retainedUserInstructions: ['Run the tests.'],
    });
  });

  it('requires conversationId', () => {
    const result = parseEvalRequest(incrementalBody({ conversationId: '  ' }));
    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ field: 'conversationId' }),
    });
  });

  it('rejects the legacy cumulative conversation envelope', () => {
    const result = parseEvalRequest(
      incrementalBody({ delta: undefined, conversation: { transcript: [] } }),
    );
    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ field: 'conversation' }),
    });
  });

  it('rejects the legacy top-level sessionId', () => {
    const result = parseEvalRequest(incrementalBody({ sessionId: 'session_1' }));
    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ field: 'sessionId' }),
    });
  });

  it('returns canonical parser field errors', () => {
    const result = parseEvalRequest({
      stage: 'tool_call_pre',
      conversationId: 'conv_1',
      toolCall: { kind: 'unsupported', name: 'Bash' },
    });

    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ field: 'toolCall.kind' }),
    });
  });

  it('rejects tenant and capability selectors so the server owns scope and rules', () => {
    for (const field of ['projectId', 'targets', 'owners', 'ruleIds', 'rule_ids']) {
      const result = parseEvalRequest({
        stage: 'conversation_settled',
        conversationId: 'conv_1',
        [field]: field === 'projectId' ? 'project_other' : ['diagnosis'],
      });
      expect(result).toMatchObject({
        ok: false,
        error: { field, message: expect.stringContaining(field) },
      });
    }
  });

  it('parses conversation settlement and normalized trace ids', () => {
    const result = parseEvalRequest({
      stage: 'conversation_settled',
      conversationId: ' conv_1 ',
      traceIds: ['trace_2', 'trace_1', 'trace_2'],
    });

    expect(result).toEqual({
      ok: true,
      value: {
        stage: 'conversation_settled',
        conversationId: 'conv_1',
        traceIds: ['trace_2', 'trace_1'],
      },
    });
  });

  it('rejects an unknown stage', () => {
    expect(parseEvalRequest({ stage: 'turn_end' })).toEqual({
      ok: false,
      error: { field: 'stage', message: 'stage must be tool_call_pre or conversation_settled' },
    });
  });

  it('builds closed AgentToolEvidence from envelope + merged conversation', () => {
    const parsed = parseEvalRequest(incrementalBody());
    if (!parsed.ok) throw new Error(parsed.error.message);
    if (parsed.value.stage !== 'tool_call_pre') throw new Error('expected tool_call_pre');

    const conversation = mergeIncrementalConversation({
      stored: null,
      delta: parsed.value.delta,
      retainedUserInstructions: parsed.value.retainedUserInstructions,
    });
    const evidence = buildToolCallEvidence(parsed.value, conversation);

    expect(evidence.conversationId).toBe('conv_1');
    expect(evidence.pendingToolCall).toMatchObject({ callId: 'call_1', kind: 'shell' });
    expect(evidence.conversation?.transcript).toHaveLength(2);
    expect(evidence).not.toHaveProperty('stage');
  });
});
