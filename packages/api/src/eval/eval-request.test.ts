import { describe, expect, it } from 'vitest';
import { parseEvalRequest, toToolCallPreEvidence } from './eval-request.js';

describe('parseEvalRequest', () => {
  it('parses camelCase tool-call evidence into the unified request', () => {
    const result = parseEvalRequest({
      stage: 'tool_call_pre',
      source: 'claude',
      sessionId: 'session_1',
      conversation: {
        transcript: [
          { kind: 'user', source: 'root_user', text: 'Run the tests.' },
          { kind: 'tool_output', callId: 'call_1', name: 'Bash', text: 'ok', isError: false },
        ],
        retainedUserInstructions: ['Run the tests.'],
        isCompacted: false,
        transcriptTruncated: false,
      },
      toolCall: {
        callId: 'call_1',
        kind: 'shell',
        name: 'Bash',
        arguments: { command: 'npm test' },
        cwd: '/repo',
        justification: 'verify change',
        argumentsTruncated: false,
      },
      runtime: {
        sandboxMode: 'workspace-write',
        approvalPolicy: 'on-request',
        network: 'restricted',
      },
      agent: { origin: 'main', delegationDepth: 0 },
      workspace: { cwd: '/repo' },
    });

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value).toMatchObject({
      stage: 'tool_call_pre',
      sessionId: 'session_1',
      toolCall: {
        callId: 'call_1',
        kind: 'shell',
        name: 'Bash',
        arguments: { command: 'npm test' },
      },
      conversation: {
        transcript: [
          { kind: 'user', source: 'root_user', text: 'Run the tests.' },
          {
            kind: 'tool_output',
            callId: 'call_1',
            name: 'Bash',
            text: 'ok',
          },
        ],
      },
    });
  });

  it('returns canonical camelCase parser field errors', () => {
    const result = parseEvalRequest({
      stage: 'tool_call_pre',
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

  it('projects tool_call_pre onto the closed AgentToolEvidence shape', () => {
    const result = parseEvalRequest({
      stage: 'tool_call_pre',
      sessionId: 'session_1',
      toolCall: { callId: 'call_1', kind: 'shell', name: 'Bash', arguments: { command: 'ls' } },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    if (result.value.stage !== 'tool_call_pre') throw new Error('expected tool_call_pre');

    const evidence = toToolCallPreEvidence(result.value);
    expect(evidence.pendingToolCall).toMatchObject({
      callId: 'call_1',
      kind: 'shell',
      name: 'Bash',
    });
    expect(evidence).not.toHaveProperty('stage');
    expect(evidence).not.toHaveProperty('toolCall');
    expect(Object.keys(evidence).sort()).toEqual(
      expect.arrayContaining(['pendingToolCall', 'sessionId']),
    );
  });
});
