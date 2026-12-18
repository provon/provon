import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { SessionEvent } from './dsh-types.js';
import type { GuardDecisionRecord } from './guard-record.js';
import { SessionTrace, type SessionTraceOptions } from './session-trace.js';

function event(type: string, seq: number, time: number, data: unknown): SessionEvent {
  return { type, seq, time, data };
}

function recorder(
  content: 'full' | 'summary' = 'full',
  options: Partial<SessionTraceOptions> = {},
) {
  const batches: OTelSpan[][] = [];
  const trace = new SessionTrace({
    sessionId: 'session-1',
    content,
    resourceAttributes: () => ({ 'service.name': 'deepseek-harness' }),
    sink: (spans) => batches.push([...spans]),
    ...options,
  });
  return { trace, batches };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const events: SessionEvent[] = [
  event('turn/start', 0, 1000, { turn: 1 }),
  event('request/header', 1, 1001, {
    header: { config: { provider: 'deepseek', model: 'deepseek-chat', maxTokens: 4096 } },
  }),
  event('step/start', 2, 1002, { turn: 1, step: 1 }),
  event('user/message', 3, 1003, {
    role: 'user',
    id: 'u1',
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'list files' }],
  }),
  event('user/message', 4, 1004, {
    role: 'user',
    id: 'u2',
    source: { kind: 'agent-instructions' },
    content: [{ type: 'text', text: 'AGENTS.md content' }],
  }),
  event('assistant/message', 5, 1100, {
    turn: 1,
    step: 1,
    message: {
      role: 'assistant',
      id: 'a1',
      content: [
        { type: 'reasoning', text: 'I should list the workspace.' },
        { type: 'text', text: 'running' },
      ],
    },
    usage: { inputTokens: 10, outputTokens: 5 },
  }),
  event('tool/call', 6, 1101, {
    turn: 1,
    step: 1,
    callId: 'call-1',
    name: 'Bash',
    arguments: '{"command":"ls"}',
  }),
  event('tool/result', 7, 1200, {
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
  event('turn/end', 8, 1300, { turn: 1, reason: { kind: 'completed' } }),
];

describe('SessionTrace', () => {
  it('projects one turn into a root, chat, and tool span', async () => {
    const { trace, batches } = recorder();
    for (const item of events) trace.handle(item);
    await settle();

    expect(batches).toHaveLength(1);
    const [root, chat, tool] = batches[0]!;
    expect(root?.name).toBe('deepseek-harness turn');
    expect(root?.status).toBe('OK');
    expect(root?.attributes['gen_ai.operation.name']).toBe('invoke_agent');
    expect(root?.attributes['provon.conversation.completion_contract']).toBe('either');
    expect(root?.attributes['gen_ai.request.max_tokens']).toBe(4096);
    expect(root?.attributes['gen_ai.input.messages']).toEqual([
      { role: 'user', content: 'list files' },
    ]);
    expect(root?.attributes['gen_ai.agent.id']).toBe('deepseek-harness');

    expect(chat?.name).toBe('chat');
    expect(chat?.attributes['gen_ai.request.model']).toBe('deepseek-chat');
    expect(chat?.attributes['gen_ai.usage.input_tokens']).toBe(10);
    expect(chat?.attributes['gen_ai.output.messages']).toEqual([
      { role: 'assistant', content: 'running' },
    ]);
    expect(chat?.attributes['provon.dsh.reasoning']).toBe('I should list the workspace.');
    expect(chat?.attributes['gen_ai.input.messages']).toBeUndefined();

    expect(tool?.name).toBe('execute_tool Bash');
    expect(tool?.parent_span_id).toBe(chat?.span_id);
    expect(tool?.attributes['gen_ai.tool.call.arguments']).toBe('{"command":"ls"}');
    expect(tool?.attributes['gen_ai.tool.call.result']).toBe('a.ts');
    expect(tool?.status).toBe('OK');
  });

  it('redacts content in summary mode', async () => {
    const { trace, batches } = recorder('summary');
    for (const item of events) trace.handle(item);
    await settle();

    const [root, chat, tool] = batches[0]!;
    expect(root?.attributes['provon.content.redacted']).toBe(true);
    expect(root?.attributes['gen_ai.input.messages']).toBeUndefined();
    expect(chat?.attributes['gen_ai.output.messages']).toBeUndefined();
    expect(chat?.attributes['provon.dsh.reasoning']).toBeUndefined();
    expect(tool?.attributes['gen_ai.tool.call.arguments']).toBeUndefined();
    expect(tool?.attributes['gen_ai.tool.call.result']).toBeUndefined();
  });

  it('marks a failed turn on the root span', async () => {
    const { trace, batches } = recorder();
    for (const item of events.slice(0, 4)) trace.handle(item);
    trace.handle(
      event('turn/end', 9, 1400, {
        turn: 1,
        reason: { kind: 'error', error: { code: 'PROVIDER_ERROR', message: 'rate limited' } },
      }),
    );
    await settle();

    const [root] = batches[0]!;
    expect(root?.status).toBe('ERROR');
    expect(root?.attributes['error.type']).toBe('PROVIDER_ERROR');
    expect(root?.attributes['error.message']).toBe('rate limited');
  });

  it('closes a call without a result as a failed tool span', async () => {
    const { trace, batches } = recorder();
    for (const item of events.slice(0, 7)) trace.handle(item);
    trace.handle(event('turn/end', 8, 1300, { turn: 1, reason: { kind: 'aborted' } }));
    await settle();

    const spans = batches[0]!;
    const tool = spans.find((span) => span.name === 'execute_tool Bash');
    expect(tool?.status).toBe('ERROR');
    expect(tool?.attributes['error.type']).toBe('tool_result_missing');
    expect(tool?.attributes['gen_ai.tool.call.id']).toBe('call-1');
  });

  it('marks a non-zero bash exit code as an error', async () => {
    const { trace, batches } = recorder();
    for (const item of events.slice(0, 7)) trace.handle(item);
    trace.handle(
      event('tool/result', 8, 1210, {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          id: 't1',
          source: { kind: 'tool', callId: 'call-1' },
          toolCallId: 'call-1',
          content: [{ type: 'text', text: 'stderr\n[exit code: 2]' }],
        },
      }),
    );
    trace.handle(event('turn/end', 9, 1300, { turn: 1, reason: { kind: 'completed' } }));
    await settle();

    const tool = batches[0]!.find((span) => span.name === 'execute_tool Bash');
    expect(tool?.status).toBe('ERROR');
    expect(tool?.attributes['provon.tool.exit_code']).toBe(2);
    expect(tool?.attributes['error.type']).toBe('tool_exit_code');
  });

  it('attaches guard decisions to the tool span instead of a new root trace', async () => {
    const { trace, batches } = recorder();
    for (const item of events.slice(0, 6)) trace.handle(item);
    const record: GuardDecisionRecord = {
      at: 1110,
      startedAt: 1100,
      decision: 'deny',
      mode: 'enforce',
      matched: true,
      wouldBlock: true,
      rule: { pluginId: 'provon.guard.secret-leak', action: 'block' },
      reason: 'reads a secret',
      failed: false,
      authorization: false,
      payloadTooLarge: false,
      cwd: '/workspace',
    };
    expect(trace.recordGuard('call-1', 'Bash', Promise.resolve(record))).toBe(true);
    for (const item of events.slice(6)) trace.handle(item);
    await settle();

    const spans = batches[0]!;
    expect(spans.filter((span) => span.parent_span_id === null)).toHaveLength(1);
    const tool = spans.find((span) => span.name === 'execute_tool Bash');
    expect(tool?.status).toBe('ERROR');
    expect(tool?.attributes['error.type']).toBe('provon_guard_denied');
    expect(tool?.attributes['provon.guard.decision']).toBe('deny');
    expect(tool?.attributes['provon.guard.rule']).toBe('provon.guard.secret-leak');
    expect(tool?.events.map((entry) => entry.name)).toContain('provon.guard.match');
  });

  it('records posture, approval, and job evidence on the turn', async () => {
    const { trace, batches } = recorder();
    trace.handle(event('permission/preset', 0, 900, { preset: 'danger-full-access' }));
    trace.handle(event('sandbox/mode', 1, 901, { mode: 'danger-full-access' }));
    trace.handle(event('approval/policy', 2, 902, { policy: 'never' }));
    for (const item of events.slice(0, -1)) trace.handle(item);
    trace.handle(
      event('approval/asked', 9, 1102, {
        id: 'approval-1',
        toolName: 'Bash',
        callId: 'call-1',
        reason: 'run a shell command',
      }),
    );
    trace.handle(
      event('approval/decided', 10, 1103, { id: 'approval-1', outcome: 'allowed-once' }),
    );
    trace.handle(
      event('job/registered', 11, 1104, {
        jobId: 'job-1',
        kind: 'bash',
        toolCall: { callId: 'call-1' },
      }),
    );
    trace.handle(
      event('job/settled', 12, 1290, {
        jobId: 'job-1',
        status: 'completed',
        detail: 'exit code: 0',
        toolCall: { callId: 'call-1' },
      }),
    );
    trace.handle(events[events.length - 1]!);
    await settle();

    const [root, , tool] = batches[0]!;
    expect(root?.attributes['provon.permission.preset']).toBe('danger-full-access');
    expect(root?.attributes['provon.sandbox.mode']).toBe('danger-full-access');
    expect(root?.attributes['provon.approval.policy']).toBe('never');
    expect(tool?.attributes['provon.approval.outcome']).toBe('allowed-once');
    expect(tool?.attributes['provon.job.status']).toBe('completed');
    expect(tool?.attributes['provon.job.exit_code']).toBe(0);
  });

  it('keeps subagent runs in the parent conversation with their own identity', async () => {
    const { trace, batches } = recorder('full', {
      sessionId: 'child-session',
      conversationId: 'parent-session',
      completionContract: false,
      agent: () => ({ id: 'reviewer', name: 'Independent review' }),
    });
    for (const item of events) trace.handle(item);
    await settle();

    const [root, chat, tool] = batches[0]!;
    for (const span of [root, chat, tool]) {
      expect(span?.attributes['gen_ai.conversation.id']).toBe('parent-session');
      expect(span?.attributes['gen_ai.agent.id']).toBe('reviewer');
      expect(span?.conversation_id).toBe('parent-session');
    }
    expect(root?.attributes['provon.conversation.completion_contract']).toBeUndefined();
  });

  it('closes an open turn as interrupted when the session leaves', async () => {
    const { trace, batches } = recorder();
    for (const item of events.slice(0, 7)) trace.handle(item);
    await trace.dispose(1400);

    const [root] = batches[0]!;
    expect(root?.status).toBe('ERROR');
    expect(root?.attributes['error.type']).toBe('interrupted');
    const tool = batches[0]!.find((span) => span.name === 'execute_tool Bash');
    expect(tool?.attributes['error.type']).toBe('tool_result_missing');
  });

  it('projects inbox splice/delete records and context window into the turn trace', async () => {
    const { trace, batches } = recorder();
    trace.handle(
      event('agent/inbox/spliced', 3, 1000, {
        target: 'next-turn',
        start: 0,
        inserted: [{ id: 'injected-1', role: 'user', content: [{ type: 'text', text: 'do x' }] }],
      }),
    );
    trace.handle(event('turn/start', 4, 1001, { turn: 1 }));
    trace.handle(
      event('agent/inbox/spliced', 5, 1002, {
        target: 'next-turn',
        start: 0,
        removedCount: 1,
        inserted: [],
      }),
    );
    trace.handle(
      event('request/context', 6, 1003, {
        provider: 'deepseek',
        model: 'deepseek-chat',
        contextWindow: 1048576,
      }),
    );
    trace.handle(event('turn/end', 7, 1100, { turn: 1, reason: { kind: 'completed' } }));
    await settle();

    expect(batches).toHaveLength(1);
    const spans = batches[0]!;
    const root = spans[0]!;
    expect(root.attributes['provon.context.window']).toBe(1048576);

    const splices = spans.filter((span) => span.name === 'message splice');
    expect(splices).toHaveLength(2);
    const [insert, remove] = splices;
    expect(insert?.attributes['provon.lifecycle.type']).toBe('message_splice');
    expect(insert?.attributes['provon.lifecycle.inserted_count']).toBe(1);
    expect(insert?.attributes['provon.lifecycle.removed_count']).toBeUndefined();
    expect(String(insert?.attributes['provon.transcript.record'])).toContain('do x');
    expect(remove?.attributes['provon.lifecycle.removed_count']).toBe(1);
    expect(remove?.attributes['provon.lifecycle.inserted_count']).toBe(0);
    expect(remove?.parent_span_id).toBe(root.span_id);
  });

  it('omits splice payload content in summary mode while keeping removal counts', async () => {
    const { trace, batches } = recorder('summary');
    trace.handle(event('turn/start', 1, 1000, { turn: 1 }));
    trace.handle(
      event('agent/inbox/spliced', 2, 1001, {
        target: 'next-turn',
        start: 0,
        removedCount: 2,
        inserted: [{ id: 'x', content: [{ type: 'text', text: 'secret prompt body' }] }],
      }),
    );
    trace.handle(event('turn/end', 3, 1100, { turn: 1, reason: { kind: 'completed' } }));
    await settle();

    const splice = batches[0]!.find((span) => span.name === 'message splice')!;
    expect(splice.attributes['provon.lifecycle.removed_count']).toBe(2);
    expect(splice.attributes['provon.lifecycle.inserted_count']).toBe(1);
    expect(splice.attributes['provon.transcript.record']).toBeUndefined();
    expect(splice.attributes['provon.content.redacted']).toBe(true);
  });

  it('captures compaction-shaped events as lifecycle spans', async () => {
    const { trace, batches } = recorder();
    trace.handle(event('turn/start', 1, 1000, { turn: 1 }));
    trace.handle(event('agent/inbox/compacted', 2, 1001, { trigger: 'auto', preTokens: 90000 }));
    trace.handle(event('turn/end', 3, 1100, { turn: 1, reason: { kind: 'completed' } }));
    await settle();

    const compact = batches[0]!.find((span) => span.name === 'context compaction')!;
    expect(compact).toBeDefined();
    expect(compact.attributes['provon.lifecycle.type']).toBe('context_compaction');
    expect(String(compact.attributes['provon.transcript.record'])).toContain('preTokens');
  });
});
