import { describe, expect, it } from 'vitest';
import { buildToolCallEvidence, parseGuardRequest } from './guard-request.js';
import { mergeIncrementalConversation } from './incremental-conversation.js';

function guardBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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

describe('parseGuardRequest incremental tool-call', () => {
  it('parses conversationId and delta entries', () => {
    const result = parseGuardRequest(guardBody());

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value).toMatchObject({
      conversationId: 'conv_1',
      delta: [
        { kind: 'user', source: 'root_user', text: 'Run the tests.' },
        { kind: 'tool_output', callId: 'call_1', name: 'Bash', text: 'ok' },
      ],
      pendingToolCall: { callId: 'call_1', kind: 'shell', name: 'Bash' },
      retainedUserInstructions: ['Run the tests.'],
    });
    expect(result.value).not.toHaveProperty('stage');
  });

  it('requires conversationId', () => {
    const result = parseGuardRequest(guardBody({ conversationId: '  ' }));
    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ field: 'conversationId' }),
    });
  });

  it('rejects the legacy cumulative conversation envelope', () => {
    const result = parseGuardRequest(
      guardBody({ delta: undefined, conversation: { transcript: [] } }),
    );
    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ field: 'conversation' }),
    });
  });

  it('rejects the legacy top-level sessionId', () => {
    const result = parseGuardRequest(guardBody({ sessionId: 'session_1' }));
    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ field: 'sessionId' }),
    });
  });

  it('returns canonical parser field errors', () => {
    const result = parseGuardRequest({
      conversationId: 'conv_1',
      toolCall: { kind: 'unsupported', name: 'Bash' },
    });

    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ field: 'toolCall.kind' }),
    });
  });

  it('rejects the removed stage discriminator', () => {
    const result = parseGuardRequest(guardBody({ stage: 'tool_call_pre' }));
    expect(result).toMatchObject({
      ok: false,
      error: { field: 'stage' },
    });
  });

  it('rejects tenant and capability selectors so the server owns scope and rules', () => {
    for (const field of ['projectId', 'targets', 'owners', 'ruleIds', 'rule_ids']) {
      const result = parseGuardRequest({
        conversationId: 'conv_1',
        [field]: field === 'projectId' ? 'project_other' : ['diagnosis'],
      });
      expect(result).toMatchObject({
        ok: false,
        error: { field, message: expect.stringContaining(field) },
      });
    }
  });

  it('builds closed AgentToolEvidence from envelope + merged conversation', () => {
    const parsed = parseGuardRequest(guardBody());
    if (!parsed.ok) throw new Error(parsed.error.message);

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
