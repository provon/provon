import { describe, expect, it } from 'vitest';
import { parseClaudeCodeJsonlTranscript } from './claude-code.js';
import { projectAgentTranscriptToSpans } from './otel-projection.js';

describe('Claude Code transcripts', () => {
  it('parses messages and tool events into GenAI OTel spans', () => {
    const text = [
      JSON.stringify({
        type: 'user',
        uuid: 'user-1',
        sessionId: 'session-1',
        cwd: '/repo',
        timestamp: '2026-07-25T00:00:00.000Z',
        message: { role: 'user', content: 'Fix the failing test' },
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: 'assistant-1',
        parentUuid: 'user-1',
        sessionId: 'session-1',
        timestamp: '2026-07-25T00:00:01.000Z',
        message: {
          role: 'assistant',
          model: 'claude-sonnet-4',
          content: [
            { type: 'text', text: 'I will inspect it.' },
            { type: 'tool_use', id: 'toolu-1', name: 'Read', input: { file_path: '/repo/a.ts' } },
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      }),
      JSON.stringify({
        type: 'user',
        uuid: 'tool-result-1',
        parentUuid: 'assistant-1',
        sessionId: 'session-1',
        timestamp: '2026-07-25T00:00:02.000Z',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu-1',
              content: 'const secret = "sk-test-secret-token-123456";',
            },
          ],
        },
      }),
    ].join('\n');

    const transcript = parseClaudeCodeJsonlTranscript({
      text,
      filePath: '/Users/test-user/.claude/projects/repo/session-1.jsonl',
    });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'tool_result',
    ]);
    expect(spans).toHaveLength(5);
    expect(spans[0]?.conversation_id).toBe('claude-code:session-1');
    expect(spans[0]?.attributes?.['provon.conversation.completion_contract']).toBe('either');

    const tool = spans.find((span) => span.name === 'call Read')!;
    expect(tool.gen_ai?.span_type).toBe('execute_tool');
    expect(tool.gen_ai?.tool.name).toBe('Read');
    expect(tool.gen_ai?.tool.call_arguments).toEqual({ file_path: '/repo/a.ts' });

    const result = spans.find((span) => span.name === 'result toolu-1')!;
    expect(result.gen_ai?.tool.call_result).toContain('[REDACTED]');
    expect(result.parent_span_id).toBe(tool.span_id);
  });

  it('joins the tool name onto a later tool_result event by tool_use id', () => {
    const text = [
      JSON.stringify({
        type: 'assistant',
        uuid: 'a1',
        sessionId: 's-join',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu-perm', name: 'Bash', input: { command: 'x' } }],
        },
      }),
      JSON.stringify({
        type: 'user',
        uuid: 'u1',
        sessionId: 's-join',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu-perm',
              content: 'Permission denied',
              is_error: true,
            },
          ],
        },
      }),
    ].join('\n');

    const transcript = parseClaudeCodeJsonlTranscript({ text });
    const resultEvent = transcript.events.find((event) => event.kind === 'tool_result');
    expect(resultEvent?.toolName).toBe('Bash');
    expect(resultEvent?.status).toBe('error');
  });

  it('keeps thinking blocks as reasoning and drops embedded sidechain rows', () => {
    const text = [
      JSON.stringify({
        type: 'user',
        uuid: 'parent-user',
        parentUuid: null,
        isSidechain: false,
        sessionId: 'parent-session',
        cwd: '/repo',
        timestamp: '2026-03-06T14:15:22.394Z',
        message: { role: 'user', content: 'fix the flaky retry test' },
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: 'parent-assistant',
        parentUuid: 'parent-user',
        isSidechain: false,
        sessionId: 'parent-session',
        timestamp: '2026-03-06T14:15:30.000Z',
        message: {
          role: 'assistant',
          model: 'claude-opus-4-6',
          content: [
            { type: 'thinking', thinking: 'check the retry module' },
            { type: 'text', text: 'Looking at retry.py now.' },
            { type: 'tool_use', id: 'toolu_01A', name: 'Read', input: { file_path: 'retry.py' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: 'sidechain-assistant',
        parentUuid: 'parent-user',
        isSidechain: true,
        sessionId: 'parent-session',
        agentId: 'agent-sidechain',
        timestamp: '2026-03-06T14:15:31.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Sidechain work should not appear in parent.' }],
        },
      }),
    ].join('\n');

    const transcript = parseClaudeCodeJsonlTranscript({
      text,
      filePath: '/Users/test-user/.claude/projects/repo/parent-transcript.jsonl',
    });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(transcript.sessionId).toBe('parent-session');
    expect(transcript.warnings).toEqual(['Line 3: dropped Claude Code sidechain record.']);
    expect(
      transcript.events.map((event) => `${event.kind}:${event.text ?? event.toolName ?? ''}`),
    ).toEqual([
      'message:fix the flaky retry test',
      'reasoning:check the retry module',
      'message:Looking at retry.py now.',
      'tool_call:Read',
    ]);
    expect(spans.find((span) => span.name === 'reasoning')?.gen_ai?.span_type).toBe('inference');
    expect(
      spans.some((span) =>
        JSON.stringify(span.gen_ai?.content.output_messages ?? '').includes('Sidechain work'),
      ),
    ).toBe(false);
  });

  it('groups standalone sidechain transcripts by agent id', () => {
    const text = [
      JSON.stringify({
        type: 'user',
        uuid: 'subagent-user',
        isSidechain: true,
        sessionId: 'parent-session-a',
        agentId: 'agent-123',
        timestamp: '2026-03-06T14:15:22.394Z',
        message: { role: 'user', content: 'inspect retry.py' },
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: 'subagent-assistant',
        parentUuid: 'subagent-user',
        isSidechain: true,
        sessionId: 'parent-session-b',
        agentId: 'agent-123',
        timestamp: '2026-03-06T14:15:30.000Z',
        message: {
          role: 'assistant',
          model: 'claude-opus-4-6',
          content: [{ type: 'text', text: 'The retry code is in retry.py.' }],
        },
      }),
    ].join('\n');

    const transcript = parseClaudeCodeJsonlTranscript({
      text,
      filePath: '/Users/test-user/.claude/projects/repo/parent/subagents/agent-agent-123.jsonl',
    });

    expect(transcript.sessionId).toBe('agent-123');
    expect(transcript.conversationId).toBe('claude-code:agent-123');
    expect(transcript.events.map((event) => event.text)).toEqual([
      'inspect retry.py',
      'The retry code is in retry.py.',
    ]);
    expect(transcript.warnings).toEqual([]);
  });
});
