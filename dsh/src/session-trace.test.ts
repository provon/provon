import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { SessionEvent } from './dsh-types.js';
import { SessionTrace } from './session-trace.js';

function event(type: string, seq: number, time: number, data: unknown): SessionEvent {
  return { type, seq, time, data };
}

function recorder(content: 'full' | 'summary' = 'full') {
  const batches: OTelSpan[][] = [];
  const trace = new SessionTrace({
    sessionId: 'session-1',
    content,
    resourceAttributes: () => ({ 'service.name': 'deepseek-harness' }),
    sink: (spans) => batches.push([...spans]),
  });
  return { trace, batches };
}

const events: SessionEvent[] = [
  event('turn/start', 0, 1000, { turn: 1 }),
  event('request/header', 1, 1001, {
    header: { config: { provider: 'deepseek', model: 'deepseek-chat' } },
  }),
  event('step/start', 2, 1002, { turn: 1, step: 1 }),
  event('user/message', 3, 1003, {
    role: 'user',
    id: 'u1',
    content: [{ type: 'text', text: 'list files' }],
  }),
  event('assistant/message', 4, 1100, {
    turn: 1,
    step: 1,
    message: { role: 'assistant', id: 'a1', content: [{ type: 'text', text: 'running' }] },
    usage: { inputTokens: 10, outputTokens: 5 },
  }),
  event('tool/call', 5, 1101, {
    turn: 1,
    step: 1,
    callId: 'call-1',
    name: 'Bash',
    arguments: '{"command":"ls"}',
  }),
  event('tool/result', 6, 1200, {
    turn: 1,
    step: 1,
    message: {
      role: 'tool',
      id: 't1',
      source: { kind: 'tool', callId: 'call-1' },
      toolCallId: 'call-1',
      content: [{ type: 'text', text: 'a.ts' }],
    },
  }),
  event('turn/end', 7, 1300, { turn: 1, reason: { kind: 'completed' } }),
];

describe('SessionTrace', () => {
  it('projects one turn into a root, chat, and tool span', () => {
    const { trace, batches } = recorder();
    for (const item of events) trace.handle(item);

    expect(batches).toHaveLength(1);
    const [root, chat, tool] = batches[0]!;
    expect(root?.name).toBe('deepseek-harness turn');
    expect(root?.status).toBe('OK');
    expect(root?.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(root?.attributes['gen_ai.operation.name']).toBe('invoke_agent');
    expect(root?.attributes['gen_ai.input.messages']).toEqual([
      { role: 'user', content: 'list files' },
    ]);

    expect(chat?.name).toBe('chat');
    expect(chat?.attributes['gen_ai.request.model']).toBe('deepseek-chat');
    expect(chat?.attributes['gen_ai.usage.input_tokens']).toBe(10);
    expect(chat?.attributes['gen_ai.output.messages']).toEqual([
      { role: 'assistant', content: 'running' },
    ]);

    expect(tool?.name).toBe('execute_tool Bash');
    expect(tool?.parent_span_id).toBe(chat?.span_id);
    expect(tool?.attributes['gen_ai.tool.call.arguments']).toBe('{"command":"ls"}');
    expect(tool?.attributes['gen_ai.tool.call.result']).toBe('a.ts');
    expect(tool?.status).toBe('OK');
  });

  it('redacts content in summary mode', () => {
    const { trace, batches } = recorder('summary');
    for (const item of events) trace.handle(item);

    const [root, chat, tool] = batches[0]!;
    expect(root?.attributes['provon.content.redacted']).toBe(true);
    expect(chat?.attributes['gen_ai.output.messages']).toBeUndefined();
    expect(tool?.attributes['gen_ai.tool.call.arguments']).toBeUndefined();
    expect(tool?.attributes['gen_ai.tool.call.result']).toBeUndefined();
  });

  it('marks a failed turn on the root span', () => {
    const { trace, batches } = recorder();
    for (const item of events.slice(0, 4)) trace.handle(item);
    trace.handle(
      event('turn/end', 8, 1400, {
        turn: 1,
        reason: { kind: 'error', error: { code: 'PROVIDER_ERROR', message: 'rate limited' } },
      }),
    );

    const [root] = batches[0]!;
    expect(root?.status).toBe('ERROR');
    expect(root?.attributes['error.type']).toBe('PROVIDER_ERROR');
    expect(root?.attributes['error.message']).toBe('rate limited');
  });

  it('closes a call without a result as a failed tool span', () => {
    const { trace, batches } = recorder();
    for (const item of events.slice(0, 6)) trace.handle(item);
    trace.handle(event('turn/end', 7, 1300, { turn: 1, reason: { kind: 'aborted' } }));

    const spans = batches[0]!;
    const tool = spans.find((span) => span.name === 'execute_tool Bash');
    expect(tool?.status).toBe('ERROR');
    expect(tool?.attributes['error.type']).toBe('tool_result_missing');
  });
});
