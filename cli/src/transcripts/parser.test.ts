import { describe, expect, it } from 'vitest';
import { projectAgentTranscriptToSpans } from './otel-projection.js';
import { detectAgentTranscriptFormat, parseAgentTranscript } from './parser.js';

describe('multi-source agent transcripts', () => {
  it('parses Codex JSONL rollout sessions', () => {
    const text = [
      JSON.stringify({
        timestamp: '2026-07-25T00:00:00.000Z',
        type: 'session_meta',
        payload: {
          id: 'codex-session-1',
          cwd: '/repo',
          originator: 'user',
          cli_version: '0.1.0',
          model_provider: 'openai',
          git: { branch: 'main', commit_hash: 'abc123', repository_url: 'git@example/repo' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-07-25T00:00:00.500Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 10,
              cached_input_tokens: 2,
              output_tokens: 3,
              reasoning_output_tokens: 4,
              total_tokens: 19,
            },
            last_token_usage: {
              input_tokens: 10,
              cached_input_tokens: 2,
              output_tokens: 3,
              reasoning_output_tokens: 4,
              total_tokens: 19,
            },
            model_context_window: 200000,
          },
          rate_limits: { plan_type: 'test' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-07-25T00:00:01.000Z',
        type: 'event_msg',
        payload: {
          type: 'user_message',
          message: 'Fix lint',
        },
      }),
      JSON.stringify({
        timestamp: '2026-07-25T00:00:02.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          call_id: 'call-1',
          name: 'shell',
          arguments: '{"cmd":"pnpm lint","token":"sk-secret-value-123456"}',
        },
      }),
      JSON.stringify({
        timestamp: '2026-07-25T00:00:03.000Z',
        type: 'event_msg',
        payload: {
          type: 'agent_message',
          message: 'Running lint.',
        },
      }),
      JSON.stringify({
        timestamp: '2026-07-25T00:00:04.000Z',
        type: 'event_msg',
        payload: {
          type: 'exec_command_end',
          call_id: 'call-1',
          output: 'lint passed',
        },
      }),
    ].join('\n');

    const transcript = parseAgentTranscript({
      text,
      filePath: '/Users/test-user/other-agent/sessions/rollout.jsonl',
    });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text }).source).toBe('codex');
    expect(transcript.source).toBe('codex');
    expect(transcript.conversationId).toBe('codex:codex-session-1');
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'tool_call',
      'message',
      'tool_result',
    ]);
    const root = spans.find((span) => span.name === 'Codex session')!;
    expect(root.attributes).toMatchObject({
      'gen_ai.provider.name': 'openai',
      'gen_ai.agent.version': '0.1.0',
      'gen_ai.usage.input_tokens': 10,
      'gen_ai.usage.output_tokens': 3,
      'gen_ai.usage.reasoning.output_tokens': 4,
      'gen_ai.usage.cache_read.input_tokens': 2,
    });

    const tool = spans.find((span) => span.name === 'call shell')!;
    expect(tool.gen_ai?.tool.name).toBe('shell');
    expect(tool.gen_ai?.tool.call_arguments).toEqual({
      cmd: 'pnpm lint',
      token: '[REDACTED]',
    });
  });

  it('prefers Codex visible messages over mirrored model-history messages', () => {
    const text = [
      JSON.stringify({
        timestamp: '2026-05-04T16:00:40.000Z',
        type: 'session_meta',
        payload: { id: 'codex-session-mirrored-messages', cwd: '/workspace/project' },
      }),
      JSON.stringify({
        timestamp: '2026-05-04T16:00:40.870Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'same prompt' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-05-04T16:00:40.872Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'same prompt' },
      }),
      JSON.stringify({
        timestamp: '2026-05-04T16:00:49.781Z',
        type: 'event_msg',
        payload: { type: 'agent_message', message: 'same answer' },
      }),
      JSON.stringify({
        timestamp: '2026-05-04T16:00:49.782Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'same answer' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-05-04T16:01:00.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'same prompt' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-05-04T16:01:00.002Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'same prompt' },
      }),
      JSON.stringify({
        timestamp: '2026-05-04T16:01:08.000Z',
        type: 'event_msg',
        payload: { type: 'agent_message', message: 'same answer' },
      }),
      JSON.stringify({
        timestamp: '2026-05-04T16:01:08.001Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'same answer' }],
        },
      }),
    ].join('\n');

    const transcript = parseAgentTranscript({
      text,
      filePath: '/Users/test-user/.codex/sessions/2026/05/04/rollout.jsonl',
    });

    expect(
      transcript.events.map((event) => ({
        role: event.role,
        text: event.text,
        line: event.location.line,
      })),
    ).toEqual([
      { role: 'user', text: 'same prompt', line: 3 },
      { role: 'assistant', text: 'same answer', line: 4 },
      { role: 'user', text: 'same prompt', line: 7 },
      { role: 'assistant', text: 'same answer', line: 8 },
    ]);
  });

  it('prefers Codex paginated item-completed messages over model history', () => {
    const text = [
      JSON.stringify({
        timestamp: '2026-08-06T00:00:00.000Z',
        type: 'session_meta',
        payload: { id: 'codex-session-paginated', cwd: '/workspace/project' },
      }),
      JSON.stringify({
        timestamp: '2026-08-06T00:00:01.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Fix the tests' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-08-06T00:00:01.001Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 'turn-1',
          item: {
            type: 'user_message',
            id: 'item-user-1',
            content: [{ type: 'text', text: 'Fix the tests', text_elements: [] }],
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-08-06T00:00:02.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Tests fixed.' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-08-06T00:00:02.001Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 'turn-1',
          item: {
            type: 'agent_message',
            id: 'item-agent-1',
            content: [{ type: 'text', text: 'Tests fixed.' }],
            phase: 'final_answer',
          },
        },
      }),
    ].join('\n');

    const transcript = parseAgentTranscript({
      text,
      filePath: '/Users/test-user/.codex/sessions/2026/08/06/rollout.jsonl',
    });

    expect(
      transcript.events.map((event) => ({
        id: event.id,
        role: event.role,
        text: event.text,
      })),
    ).toEqual([
      { id: 'item-user-1', role: 'user', text: 'Fix the tests' },
      { id: 'item-agent-1', role: 'assistant', text: 'Tests fixed.' },
    ]);
  });

  it('keeps Codex reasoning while dropping injected context messages', () => {
    const text = [
      JSON.stringify({
        timestamp: '2026-03-30T05:38:34.432Z',
        type: 'session_meta',
        payload: {
          id: 'codex-session-reasoning',
          cwd: '/workspace/project',
          git: { branch: 'feature/retry' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-03-30T05:38:34.450Z',
        type: 'turn_context',
        payload: { cwd: '/workspace/project', model: 'gpt-5.3-codex' },
      }),
      JSON.stringify({
        timestamp: '2026-03-30T05:38:34.500Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [
            { type: 'input_text', text: '<environment_context>metadata</environment_context>' },
          ],
        },
      }),
      JSON.stringify({
        timestamp: '2026-03-30T05:38:34.725Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'create one focused commit' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-03-30T05:38:45.000Z',
        type: 'event_msg',
        payload: { type: 'agent_reasoning', text: 'Reviewing the changed files' },
      }),
      JSON.stringify({
        timestamp: '2026-03-30T05:38:50.441Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'update_plan',
          call_id: 'call_A',
          arguments: '{"explanation":"review and commit"}',
        },
      }),
      JSON.stringify({
        timestamp: '2026-03-30T05:38:50.585Z',
        type: 'response_item',
        payload: { type: 'function_call_output', call_id: 'call_A', output: 'Plan updated' },
      }),
      JSON.stringify({
        timestamp: '2026-03-30T05:40:43.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Created one focused commit.' }],
        },
      }),
    ].join('\n');

    const transcript = parseAgentTranscript({
      text,
      filePath: '/Users/test-user/.codex/sessions/2026/03/30/rollout.jsonl',
    });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(
      transcript.events.map((event) => `${event.kind}:${event.text ?? event.toolName ?? ''}`),
    ).toEqual([
      'message:create one focused commit',
      'reasoning:Reviewing the changed files',
      'tool_call:update_plan',
      'tool_result:Plan updated',
      'message:Created one focused commit.',
    ]);
    expect(transcript.warnings).toEqual(['Line 3: dropped Codex injected context message.']);
    expect(spans.find((span) => span.name === 'reasoning')?.gen_ai?.span_type).toBe('inference');
    expect(
      spans.find((span) => span.name === 'user message')?.gen_ai?.content.input_messages,
    ).toEqual([{ role: 'user', content: 'create one focused commit' }]);
  });

  it('parses Pi JSONL session files with message envelopes', () => {
    const text = [
      JSON.stringify({
        type: 'session',
        version: 1,
        id: 'pi-session-1',
        timestamp: '2026-07-25T00:00:00.000Z',
        cwd: '/repo',
      }),
      JSON.stringify({
        type: 'message',
        id: 'msg-1',
        parentId: null,
        timestamp: '2026-07-25T00:00:01.000Z',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Investigate flaky test' }],
          timestamp: 1784937601000,
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'msg-2',
        parentId: 'msg-1',
        timestamp: '2026-07-25T00:00:02.000Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', text: 'Need to inspect the test.' },
            { type: 'text', text: 'I will inspect the file.' },
          ],
          provider: 'anthropic',
          model: 'pi-model',
          usage: {
            input: 1,
            output: 2,
            cacheRead: 3,
            cacheWrite: 4,
            reasoning: 5,
          },
          stopReason: 'stop',
          responseId: 'resp-1',
          timestamp: 1784937602000,
        },
      }),
    ].join('\n');

    const transcript = parseAgentTranscript({
      text,
      filePath: '/Users/test-user/other-agent/sessions/pi-session-1.jsonl',
    });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text }).source).toBe('pi');
    expect(transcript.source).toBe('pi');
    expect(transcript.conversationId).toBe('pi:pi-session-1');
    expect(transcript.projectPath).toBe('/repo');
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'reasoning',
      'message',
    ]);
    expect(spans.find((span) => span.name === 'Pi session')).toBeTruthy();
    const assistant = spans.find((span) => span.name === 'assistant message')!;
    expect(assistant.gen_ai?.response.model).toBe('pi-model');
    expect(assistant.gen_ai?.usage).toMatchObject({
      input_tokens: 1,
      output_tokens: 2,
      cache_read_input_tokens: 3,
      cache_creation_input_tokens: 4,
      reasoning_output_tokens: 5,
    });
    expect(assistant.attributes).toMatchObject({
      'gen_ai.response.id': 'resp-1',
      'gen_ai.response.finish_reasons': ['stop'],
    });
  });

  it('parses native Pi thinking, tool calls, and tool results from content blocks', () => {
    const text = [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'pi-session-tools',
        timestamp: '2026-07-24T06:21:03.508Z',
        cwd: '/home/test-user/pi-demo',
      }),
      JSON.stringify({
        type: 'model_change',
        id: 'model-1',
        timestamp: '2026-07-24T06:21:03.543Z',
        provider: 'anthropic',
        modelId: 'claude-sonnet-5',
      }),
      JSON.stringify({
        type: 'message',
        id: 'user-1',
        parentId: 'model-1',
        timestamp: '2026-07-24T06:21:03.547Z',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Create notes.txt, then show it with bash.' }],
          timestamp: 1784874063547,
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'assistant-1',
        parentId: 'user-1',
        timestamp: '2026-07-24T06:21:03.578Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'I need to write the file first.' },
            {
              type: 'toolCall',
              id: 'toolu_pi_1',
              name: 'write',
              arguments: { path: 'notes.txt', content: 'TODO:\n- collect traces\n' },
            },
          ],
          provider: 'anthropic',
          model: 'claude-sonnet-5',
          stopReason: 'toolUse',
          responseId: 'msg_1',
          timestamp: 1784874063578,
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'tool-result-1',
        parentId: 'assistant-1',
        timestamp: '2026-07-24T06:21:03.580Z',
        message: {
          role: 'toolResult',
          toolCallId: 'toolu_pi_1',
          toolName: 'write',
          content: [{ type: 'text', text: 'Successfully wrote 23 bytes to notes.txt' }],
          isError: false,
          timestamp: 1784874063580,
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'assistant-2',
        parentId: 'tool-result-1',
        timestamp: '2026-07-24T06:21:03.585Z',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'toolCall',
              id: 'toolu_pi_2',
              name: 'bash',
              arguments: { command: 'cat notes.txt' },
            },
          ],
          provider: 'anthropic',
          model: 'claude-sonnet-5',
          stopReason: 'toolUse',
          responseId: 'msg_2',
          timestamp: 1784874063585,
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'tool-result-2',
        parentId: 'assistant-2',
        timestamp: '2026-07-24T06:21:03.640Z',
        message: {
          role: 'toolResult',
          toolCallId: 'toolu_pi_2',
          toolName: 'bash',
          content: [{ type: 'text', text: 'TODO:\n- collect traces\n' }],
          isError: false,
          timestamp: 1784874063640,
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'assistant-3',
        parentId: 'tool-result-2',
        timestamp: '2026-07-24T06:21:03.700Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Done.' }],
          provider: 'anthropic',
          model: 'claude-sonnet-5',
          stopReason: 'stop',
          responseId: 'msg_3',
          timestamp: 1784874063700,
        },
      }),
    ].join('\n');

    const transcript = parseAgentTranscript({
      text,
      filePath:
        '/Users/test-user/.pi/agent/sessions/-home-test-user-pi-demo/20260724_pi-session-tools.jsonl',
    });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'reasoning',
      'tool_call',
      'tool_result',
      'tool_call',
      'tool_result',
      'message',
    ]);
    expect(
      spans.find((span) => span.name === 'reasoning')?.gen_ai?.content.output_messages,
    ).toEqual([{ role: 'assistant', content: 'I need to write the file first.' }]);
    expect(spans.find((span) => span.name === 'call write')?.gen_ai?.tool).toMatchObject({
      name: 'write',
      call_id: 'toolu_pi_1',
      call_arguments: { path: 'notes.txt', content: 'TODO:\n- collect traces\n' },
    });
    expect(spans.find((span) => span.name === 'result toolu_pi_2')?.gen_ai?.tool).toMatchObject({
      name: 'bash',
      call_id: 'toolu_pi_2',
      call_result: 'TODO:\n- collect traces\n',
    });
  });

  it('falls back to a generic code-agent parser for role/content message logs', () => {
    const text = JSON.stringify({
      id: 'generic-session-1',
      cwd: '/repo',
      messages: [
        {
          id: 'msg-1',
          role: 'assistant',
          timestamp: '2026-07-25T00:00:00.000Z',
          content: 'Generic agent response',
        },
      ],
    });

    const transcript = parseAgentTranscript({
      text,
      filePath: '/Users/test-user/custom-agent/sessions/transcript.json',
    });

    expect(detectAgentTranscriptFormat({ text }).source).toBe('generic');
    expect(transcript.source).toBe('generic');
    expect(transcript.events).toHaveLength(1);
    const root = projectAgentTranscriptToSpans(transcript)[0];
    expect(root?.name).toBe('Agent session');
    expect(root?.attributes?.['provon.conversation.completion_contract']).toBeUndefined();
  });

  it('captures Codex compaction records as lifecycle events with the full payload', () => {
    const text = [
      JSON.stringify({
        timestamp: '2026-03-30T05:38:34.432Z',
        type: 'session_meta',
        payload: { id: 'codex-session-compact', cwd: '/workspace/project' },
      }),
      JSON.stringify({
        timestamp: '2026-03-30T05:40:00.000Z',
        type: 'event_msg',
        payload: {
          type: 'compacted',
          trigger: 'auto',
          pre_tokens: 190000,
          summary: 'Compacted prior work on the retry flow.',
        },
      }),
    ].join('\n');

    const transcript = parseAgentTranscript({
      text,
      filePath: '/Users/test-user/.codex/sessions/2026/03/30/rollout.jsonl',
    });

    const lifecycle = transcript.events.filter((event) => event.kind === 'lifecycle');
    expect(lifecycle).toHaveLength(1);
    expect(lifecycle[0]?.lifecycleType).toBe('context_compaction');
    expect(lifecycle[0]?.text).toBe('Compacted prior work on the retry flow.');
    expect(lifecycle[0]?.attributes['provon.transcript.record_type']).toBe('compacted');
    const record = lifecycle[0]?.attributes['provon.transcript.record'] as {
      trigger?: string;
      pre_tokens?: number;
    };
    expect(record.trigger).toBe('auto');
    expect(record.pre_tokens).toBe(190000);

    const spans = projectAgentTranscriptToSpans(transcript);
    const span = spans.find((item) => item.name === 'context compaction');
    expect(span?.attributes['gen_ai.operation.name']).toBe('session_lifecycle');
  });
});

describe('Antigravity and Qwen Code transcript formats', () => {
  it('parses Antigravity transcript.jsonl records and derives the conversation id from brain/', () => {
    const text = [
      JSON.stringify({
        source: 'USER_EXPLICIT',
        created_at: '2026-07-17T09:00:00Z',
        content:
          '<USER_REQUEST>Check the build.<ADDITIONAL_METADATA>{"cwd":"/work/api"}</ADDITIONAL_METADATA></USER_REQUEST>',
      }),
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-07-17T09:00:02Z',
        content: 'Running the build now.',
        tool_calls: [{ name: 'run_command', args: '{"CommandLine":"npm run build"}' }],
      }),
      JSON.stringify({
        source: 'MODEL',
        type: 'RUN_COMMAND',
        created_at: '2026-07-17T09:00:03Z',
        content: 'build passed',
      }),
    ].join('\n');
    const filePath =
      '/Users/test-user/.gemini/antigravity-cli/brain/conv-1/.system_generated/logs/transcript.jsonl';
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath }).source).toBe('antigravity');
    expect(transcript.source).toBe('antigravity');
    expect(transcript.sessionId).toBe('conv-1');
    expect(transcript.conversationId).toBe('antigravity:conv-1');
    expect(transcript.cwd).toBe('/work/api');
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'tool_result',
    ]);
    expect(transcript.events[0]?.text).toBe('Check the build.');
    expect(spans.find((span) => span.name === 'Antigravity session')).toBeTruthy();
    expect(spans.find((span) => span.name === 'call run_command')).toBeTruthy();
  });

  it('parses Qwen Code JSONL messages stored under message.parts', () => {
    const text = [
      JSON.stringify({
        type: 'user',
        sessionId: 'session-7',
        timestamp: '2026-07-17T09:00:00Z',
        message: { role: 'user', parts: [{ text: 'Fix the failing check.' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'session-7',
        timestamp: '2026-07-17T09:00:01Z',
        message: {
          role: 'model',
          parts: [
            { text: 'The failing check is in parser.go.', thought: true },
            { text: 'I will patch parser.go.' },
          ],
        },
      }),
    ].join('\n');
    const transcript = parseAgentTranscript({
      text,
      filePath: '/Users/test-user/.qwen/tmp/project/chats/session-7.jsonl',
    });

    expect(detectAgentTranscriptFormat({ text }).source).toBe('qwen');
    expect(transcript.source).toBe('qwen');
    expect(transcript.sessionId).toBe('session-7');
    expect(transcript.conversationId).toBe('qwen:session-7');
    expect(transcript.events.map((event) => `${event.kind}:${event.role}:${event.text}`)).toEqual([
      'message:user:Fix the failing check.',
      'reasoning:assistant:The failing check is in parser.go.',
      'message:assistant:I will patch parser.go.',
    ]);
  });

  it('parses Kimi wire.jsonl messages, loop events, and tool calls', () => {
    const text = [
      JSON.stringify({
        type: 'metadata',
        protocol_version: '1.5',
        created_at: 1798016712092,
      }),
      JSON.stringify({
        type: 'context.append_message',
        time: 1798016712155,
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Fix the test.' }],
          id: 'msg_user',
          origin: { kind: 'user' },
        },
      }),
      JSON.stringify({
        type: 'context.append_loop_event',
        time: 1798016712200,
        event: {
          type: 'content.part',
          uuid: 'part_1',
          block: 0,
          part: { type: 'text', text: 'Running tests.' },
        },
      }),
      JSON.stringify({
        type: 'context.append_loop_event',
        time: 1798016712300,
        event: {
          type: 'tool.call',
          uuid: 'call_u1',
          toolCallId: 'call_1',
          name: 'Bash',
          args: { command: 'pnpm test' },
        },
      }),
      JSON.stringify({
        type: 'context.append_loop_event',
        time: 1798016712400,
        event: {
          type: 'tool.result',
          parentUuid: 'call_u1',
          toolCallId: 'call_1',
          result: { output: [{ type: 'text', text: 'tests passed' }] },
        },
      }),
    ].join('\n');
    const filePath =
      '/Users/test-user/.kimi-code/sessions/wd_workspace_abc/session_abc/agents/main/wire.jsonl';
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath }).source).toBe('kimi');
    expect(transcript.source).toBe('kimi');
    expect(transcript.sessionId).toBe('session_abc');
    expect(transcript.conversationId).toBe('kimi:session_abc');
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'tool_result',
    ]);
    expect(transcript.events[0]?.text).toBe('Fix the test.');
    expect(transcript.events[2]?.toolName).toBe('Bash');
    expect(transcript.events[3]?.toolResult).toBe('tests passed');
    expect(spans.find((span) => span.name === 'Kimi Code CLI session')).toBeTruthy();
  });

  it('parses MiniMax Code canonical messages.jsonl envelopes', () => {
    const sessionId = 'mvs_session_1';
    const encoded = Buffer.from(sessionId, 'utf8').toString('base64url');
    const text = [
      JSON.stringify({
        message_id: 'msg-u',
        turn_id: 'turn-1',
        message: { role: 'user', content: 'List files.', timestamp: 1_700_000_000_000 },
      }),
      JSON.stringify({
        message_id: 'msg-a',
        turn_id: 'turn-1',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking files.' },
            { type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command: 'ls' } },
          ],
          timestamp: 1_700_000_001_000,
        },
      }),
      JSON.stringify({
        message_id: 'msg-r',
        turn_id: 'turn-1',
        message: {
          role: 'toolResult',
          toolCallId: 'tc1',
          toolName: 'bash',
          content: [{ type: 'text', text: 'notes.txt' }],
          timestamp: 1_700_000_002_000,
        },
      }),
    ].join('\n');
    const filePath = `/Users/test-user/.minimax/v2/sessions/2026/12/24/10-00-00-000-session_${encoded}/messages.jsonl`;
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath }).source).toBe('minimax');
    expect(transcript.source).toBe('minimax');
    expect(transcript.sessionId).toBe(sessionId);
    expect(transcript.conversationId).toBe(`minimax:${sessionId}`);
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'tool_result',
    ]);
    expect(transcript.events[2]?.toolName).toBe('bash');
    expect(transcript.events[3]?.text).toBe('notes.txt');
    expect(spans.find((span) => span.name === 'MiniMax Code session')).toBeTruthy();
  });

  it('parses Hermes conversation-history messages with the hermes source override', () => {
    const text = [
      JSON.stringify({
        type: 'hermes_message',
        id: 'hermes-msg-0',
        uuid: 'hermes-msg-0',
        sessionId: 'session_h',
        cwd: '/work/app',
        model: 'test-model',
        role: 'user',
        content: 'Run the tests.',
      }),
      JSON.stringify({
        type: 'hermes_message',
        id: 'hermes-msg-1',
        uuid: 'hermes-msg-1',
        sessionId: 'session_h',
        cwd: '/work/app',
        model: 'test-model',
        role: 'assistant',
        content: 'Running tests.',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'terminal', arguments: '{"command":"npm test"}' },
          },
        ],
      }),
      JSON.stringify({
        type: 'hermes_message',
        id: 'hermes-msg-2',
        uuid: 'hermes-msg-2',
        sessionId: 'session_h',
        cwd: '/work/app',
        model: 'test-model',
        role: 'tool',
        tool_call_id: 'call_1',
        content: 'tests passed',
      }),
      JSON.stringify({
        type: 'hermes_message',
        id: 'hermes-msg-3',
        uuid: 'hermes-msg-3',
        sessionId: 'session_h',
        cwd: '/work/app',
        model: 'test-model',
        role: 'assistant',
        content: 'All tests passed.',
      }),
    ].join('\n');
    const transcript = parseAgentTranscript({
      text,
      filePath: 'hermes-session_h.jsonl',
      sourceOverride: 'hermes',
    });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(transcript.source).toBe('hermes');
    expect(transcript.sessionId).toBe('session_h');
    expect(transcript.conversationId).toBe('hermes:session_h');
    expect(transcript.cwd).toBe('/work/app');
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'tool_result',
      'message',
    ]);
    expect(transcript.events[2]?.toolName).toBe('terminal');
    expect(transcript.events[3]?.toolResult).toBe('tests passed');
    expect(transcript.startedAtMs).toBeGreaterThan(0);
    expect(transcript.events.every((event) => (event.timestampMs ?? 0) > 0)).toBe(true);
    expect(spans.find((span) => span.name === 'Hermes Agent session')).toBeTruthy();
  });

  it('parses WorkBuddy tree transcripts and keeps only the active branch', () => {
    const text = [
      JSON.stringify({
        id: 'u1',
        type: 'message',
        role: 'user',
        parentId: '',
        sessionId: 'sess-1',
        timestamp: 1_700_000_000_000,
        content: [
          {
            type: 'input_text',
            text: '<system-reminder data-role="user-context"><user_query>Fix the bug.</user_query></system-reminder>',
          },
        ],
      }),
      JSON.stringify({
        id: 'a1',
        type: 'message',
        role: 'assistant',
        parentId: 'u1',
        sessionId: 'sess-1',
        timestamp: 1_700_000_001_000,
        content: [{ type: 'output_text', text: 'Checking the tests.' }],
      }),
      JSON.stringify({
        id: 'a1',
        type: 'function_call',
        parentId: 'a1',
        sessionId: 'sess-1',
        callId: 'call_1',
        name: 'Bash',
        arguments: '{"command":"pnpm test"}',
        timestamp: 1_700_000_002_000,
      }),
      JSON.stringify({
        id: 'r1',
        type: 'function_call_result',
        role: 'tool',
        parentId: 'a1',
        sessionId: 'sess-1',
        callId: 'call_1',
        output: [{ type: 'text', text: 'tests passed' }],
        timestamp: 1_700_000_003_000,
      }),
      JSON.stringify({
        id: 'abandoned',
        type: 'message',
        role: 'assistant',
        parentId: 'u1',
        sessionId: 'sess-1',
        timestamp: 1_700_000_005_000,
        content: [{ type: 'output_text', text: 'Old branch.' }],
      }),
      JSON.stringify({
        id: 'a2',
        type: 'message',
        role: 'assistant',
        parentId: 'r1',
        sessionId: 'sess-1',
        timestamp: 1_700_000_004_000,
        content: [{ type: 'output_text', text: 'Fixed.' }],
      }),
    ].join('\n');
    const filePath = '/Users/test-user/.workbuddy/projects/-repo/sess-1.jsonl';
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath }).source).toBe('workbuddy');
    expect(transcript.source).toBe('workbuddy');
    expect(transcript.sessionId).toBe('sess-1');
    expect(transcript.conversationId).toBe('workbuddy:sess-1');
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'tool_result',
      'message',
    ]);
    expect(transcript.events[0]?.text).toBe('Fix the bug.');
    expect(transcript.events[2]?.toolName).toBe('Bash');
    expect(transcript.events[3]?.text).toBe('tests passed');
    expect(transcript.events.some((event) => event.text === 'Old branch.')).toBe(false);
    expect(spans.find((span) => span.name === 'WorkBuddy session')).toBeTruthy();
  });

  it('parses synthetic TRAE event transcripts with the trae source override', () => {
    const text = [
      JSON.stringify({
        type: 'trae_message',
        id: 'trae-user-1',
        sessionId: 'session_t',
        cwd: '/repo',
        role: 'user',
        content: 'Run the tests.',
      }),
      JSON.stringify({
        type: 'trae_message',
        id: 'trae-call-1',
        sessionId: 'session_t',
        cwd: '/repo',
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'tool-1',
            type: 'function',
            function: { name: 'RunCommand', arguments: '{"command":"npm test"}' },
          },
        ],
      }),
      JSON.stringify({
        type: 'trae_message',
        id: 'trae-result-1',
        sessionId: 'session_t',
        cwd: '/repo',
        role: 'tool',
        tool_call_id: 'tool-1',
        content: 'tests passed',
      }),
    ].join('\n');
    const transcript = parseAgentTranscript({
      text,
      filePath: 'trae-session_t.jsonl',
      sourceOverride: 'trae',
    });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(transcript.source).toBe('trae');
    expect(transcript.sessionId).toBe('session_t');
    expect(transcript.conversationId).toBe('trae:session_t');
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'tool_call',
      'tool_result',
    ]);
    expect(transcript.events[1]?.toolName).toBe('RunCommand');
    expect(spans.find((span) => span.name === 'TRAE / TRAE CN session')).toBeTruthy();
    expect(transcript.startedAtMs).toBeGreaterThan(0);
    expect(transcript.events.every((event) => (event.timestampMs ?? 0) > 0)).toBe(true);
  });
});

describe('host transcript attribution and tool spans', () => {
  it('detects CodeBuddy transcripts before WorkBuddy and keeps codebuddy attribution', () => {
    const sessionId = '01a2a402-27e2-7115-b9c8-6852418e04b4';
    const text = [
      JSON.stringify({
        id: 'u1',
        timestamp: 1798047936000,
        type: 'message',
        role: 'user',
        sessionId,
        cwd: '/repo',
        __codebuddyLocal: { sensitiveUserInputReviewed: true },
        content: [
          {
            type: 'input_text',
            text: '<system-reminder data-role="hook" data-hook-event="SessionStart">context</system-reminder>\nRun echo.',
          },
        ],
      }),
      JSON.stringify({
        type: 'session-meta',
        id: 'meta-1',
        sessionId,
        timestamp: 1798047936100,
        contextWindow: {},
      }),
      JSON.stringify({
        id: 'a1',
        parentId: 'u1',
        timestamp: 1798047937000,
        type: 'message',
        role: 'assistant',
        sessionId,
        cwd: '/repo',
        content: [{ type: 'output_text', text: 'Running.' }],
      }),
      JSON.stringify({
        id: 'call1',
        parentId: 'a1',
        timestamp: 1798047937100,
        type: 'function_call',
        sessionId,
        cwd: '/repo',
        name: 'Bash',
        callId: 'call_1',
        arguments: '{"command":"echo OK"}',
      }),
      JSON.stringify({
        id: 'res1',
        parentId: 'call1',
        timestamp: 1798047937200,
        type: 'function_call_result',
        sessionId,
        cwd: '/repo',
        callId: 'call_1',
        status: 'completed',
        output: { type: 'text', text: 'OK' },
      }),
    ].join('\n');
    const filePath = `/Users/test-user/.codebuddy/projects/-repo/${sessionId}.jsonl`;
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath })).toEqual({
      source: 'codebuddy',
      format: 'codebuddy-jsonl',
    });
    expect(transcript.source).toBe('codebuddy');
    expect(transcript.sessionId).toBe(sessionId);
    expect(transcript.conversationId).toBe(`codebuddy:${sessionId}`);
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'tool_result',
    ]);
    expect(transcript.events[0]?.text).toBe('Run echo.');
    expect(transcript.events[2]?.toolName).toBe('Bash');
    expect(transcript.events[3]?.toolResult).toBe('OK');
    expect(transcript.startedAtMs).toBe(1798047936000);
    expect(spans.find((span) => span.name === 'CodeBuddy session')).toBeTruthy();
    expect(spans.find((span) => span.name === 'call Bash')).toBeTruthy();
  });

  it('parses Droid Anthropic-style tool blocks with the droid source and session id', () => {
    const sessionId = '41106a00-b5f5-4164-a94b-c8431674d5b1';
    const text = [
      JSON.stringify({
        type: 'session_start',
        id: sessionId,
        title: 'Run echo',
        version: 2,
        cwd: '/work',
      }),
      JSON.stringify({
        type: 'message',
        id: 'm0',
        timestamp: '2026-12-23T17:43:11.000Z',
        seq: 0,
        message: { role: 'user', content: [], visibility: 'user_only' },
      }),
      JSON.stringify({
        type: 'message',
        id: 'm1',
        timestamp: '2026-12-23T17:43:12.000Z',
        seq: 1,
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Run echo OK.' }],
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'm2',
        parentId: 'm1',
        timestamp: '2026-12-23T17:43:13.000Z',
        seq: 2,
        message: {
          role: 'assistant',
          modelId: 'custom:model',
          content: [
            { type: 'thinking', thinking: 'Need the shell tool.' },
            { type: 'text', text: 'Running it.' },
            { type: 'tool_use', id: 'call_1', name: 'Execute', input: { command: 'echo OK' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'm3',
        parentId: 'm2',
        timestamp: '2026-12-23T17:43:14.000Z',
        seq: 3,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'call_1',
              is_error: false,
              content: 'OK',
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'm4',
        parentId: 'm3',
        timestamp: '2026-12-23T17:43:15.000Z',
        seq: 4,
        message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
      }),
    ].join('\n');
    const filePath = `/Users/test-user/.factory/sessions/-work/${sessionId}.jsonl`;
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath })).toEqual({
      source: 'droid',
      format: 'droid-jsonl',
    });
    expect(transcript.source).toBe('droid');
    expect(transcript.sessionId).toBe(sessionId);
    expect(transcript.conversationId).toBe(`droid:${sessionId}`);
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'reasoning',
      'message',
      'tool_call',
      'tool_result',
      'message',
    ]);
    expect(transcript.events[3]).toMatchObject({
      toolName: 'Execute',
      toolCallId: 'call_1',
      toolArguments: { command: 'echo OK' },
    });
    expect(transcript.events[4]).toMatchObject({
      toolName: 'Execute',
      toolCallId: 'call_1',
      toolResult: 'OK',
      status: 'ok',
    });
    expect(transcript.startedAtMs).toBe(Date.parse('2026-12-23T17:43:12.000Z'));
    expect(spans.find((span) => span.name === 'Factory Droid session')).toBeTruthy();
    const firstUserSpan = spans.find((span) => span.attributes['provon.record.item_id'] === 'm1');
    const assistantSpan = spans.find((span) => span.attributes['provon.record.item_id'] === 'm2');
    expect(assistantSpan?.parent_span_id).toBe(firstUserSpan?.span_id);
    expect(spans.find((span) => span.name === 'call Execute')?.span_id).toBe(
      spans.find((span) => span.name === 'result call_1')?.parent_span_id,
    );
  });

  it('parses Cursor role/message transcripts with synthesized ordered timestamps', () => {
    const sessionId = '44f6fee3-e179-4940-a8bc-7948c61e71dc';
    const text = [
      JSON.stringify({
        role: 'user',
        sessionId,
        message: {
          content: [{ type: 'text', text: '<user_query>\nRun echo.\n</user_query>' }],
        },
      }),
      JSON.stringify({
        role: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Running.' },
            {
              type: 'tool_use',
              id: 'call_cursor_1',
              name: 'Shell',
              input: { command: 'echo OK' },
            },
          ],
        },
      }),
      JSON.stringify({
        role: 'assistant',
        message: { content: [{ type: 'text', text: 'OK' }] },
      }),
    ].join('\n');
    const filePath = `/Users/test-user/.grok/agent-host/projects/-ws/agent-transcripts/${sessionId}/${sessionId}.jsonl`;
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath })).toEqual({
      source: 'cursor',
      format: 'cursor-jsonl',
    });
    expect(transcript.source).toBe('cursor');
    expect(transcript.sessionId).toBe(sessionId);
    expect(transcript.conversationId).toBe(`cursor:${sessionId}`);
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'message',
    ]);
    expect(transcript.events[2]).toMatchObject({
      toolName: 'Shell',
      toolCallId: 'call_cursor_1',
      toolArguments: { command: 'echo OK' },
    });
    expect(transcript.startedAtMs).toBeGreaterThan(0);
    const times = transcript.events.map((event) => event.timestampMs ?? 0);
    expect(times.every((time) => time > 0)).toBe(true);
    expect(times.every((time, index) => index === 0 || time >= times[index - 1]!)).toBe(true);
    expect(spans.every((span) => span.conversation_id === `cursor:${sessionId}`)).toBe(true);
    expect(spans.every((span) => span.trace_id === transcript.traceId)).toBe(true);
    expect(spans.find((span) => span.name === 'Cursor session')).toBeTruthy();
    expect(spans.find((span) => span.name === 'call Shell')).toBeTruthy();
  });

  it('parses Qwen Code part-based transcripts with qwen attribution and tool spans', () => {
    const sessionId = '94088b9f-f280-4e29-8174-3d5184ebd31f';
    const text = [
      JSON.stringify({
        uuid: 'q1',
        parentUuid: null,
        sessionId,
        timestamp: '2026-12-23T17:43:52.213Z',
        type: 'user',
        provenance: 'real_user',
        cwd: '/work',
        version: '0.31.0',
        message: { role: 'user', parts: [{ text: 'Run echo.' }] },
      }),
      JSON.stringify({
        uuid: 'q2',
        parentUuid: 'q1',
        sessionId,
        timestamp: '2026-12-23T17:43:53.728Z',
        type: 'assistant',
        provenance: 'assistant_output',
        cwd: '/work',
        version: '0.31.0',
        model: 'deepseek-v4.1-flash-1214',
        message: {
          role: 'model',
          parts: [
            { text: 'Need the shell.', thought: true },
            {
              functionCall: {
                id: 'call_qwen_1',
                name: 'run_shell_command',
                args: { command: 'echo OK' },
              },
            },
          ],
        },
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, thoughtsTokenCount: 3 },
      }),
      JSON.stringify({
        uuid: 'q3',
        parentUuid: 'q2',
        sessionId,
        timestamp: '2026-12-23T17:43:54.081Z',
        type: 'tool_result',
        provenance: 'tool_result',
        cwd: '/work',
        version: '0.31.0',
        message: {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'call_qwen_1',
                name: 'run_shell_command',
                response: { output: 'OK' },
              },
            },
          ],
        },
        toolCallResult: { callId: 'call_qwen_1', status: 'success' },
      }),
      JSON.stringify({
        uuid: 'q4',
        parentUuid: 'q3',
        sessionId,
        timestamp: '2026-12-23T17:43:55.177Z',
        type: 'assistant',
        provenance: 'assistant_output',
        cwd: '/work',
        version: '0.31.0',
        message: { role: 'model', parts: [{ text: 'OK' }] },
      }),
    ].join('\n');
    const filePath = `/Users/test-user/.qwen/projects/-work/chats/${sessionId}.jsonl`;
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath })).toEqual({
      source: 'qwen',
      format: 'qwen-jsonl',
    });
    expect(transcript.source).toBe('qwen');
    expect(transcript.sessionId).toBe(sessionId);
    expect(transcript.conversationId).toBe(`qwen:${sessionId}`);
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'reasoning',
      'tool_call',
      'tool_result',
      'message',
    ]);
    expect(transcript.events[2]).toMatchObject({
      toolName: 'run_shell_command',
      toolCallId: 'call_qwen_1',
    });
    expect(transcript.events[3]).toMatchObject({
      toolName: 'run_shell_command',
      toolCallId: 'call_qwen_1',
      text: 'OK',
      status: 'ok',
    });
    expect(transcript.startedAtMs).toBe(Date.parse('2026-12-23T17:43:52.213Z'));
    expect(spans.find((span) => span.name === 'Qwen Code session')).toBeTruthy();
    expect(spans.find((span) => span.name === 'call run_shell_command')).toBeTruthy();
  });

  it('attaches Qwen usage once for tool-only turns and multi-thought turns', () => {
    const sessionId = '94088b9f-f280-4e29-8174-3d5184ebd31f';
    const usageMetadata = { promptTokenCount: 10, candidatesTokenCount: 2, thoughtsTokenCount: 3 };
    const text = [
      JSON.stringify({
        uuid: 'q-tool',
        sessionId,
        timestamp: '2026-12-23T17:43:52.213Z',
        type: 'assistant',
        provenance: 'assistant_output',
        message: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'call_only_tool',
                name: 'run_shell_command',
                args: { command: 'echo OK' },
              },
            },
          ],
        },
        usageMetadata,
      }),
      JSON.stringify({
        uuid: 'q-thoughts',
        sessionId,
        timestamp: '2026-12-23T17:43:53.213Z',
        type: 'assistant',
        provenance: 'assistant_output',
        message: {
          role: 'model',
          parts: [
            { text: 'First thought.', thought: true },
            { text: 'Second thought.', thought: true },
          ],
        },
        usageMetadata,
      }),
    ].join('\n');
    const transcript = parseAgentTranscript({
      text,
      filePath: `/Users/test-user/.qwen/projects/-work/chats/${sessionId}.jsonl`,
    });
    const toolEvent = transcript.events.find((event) => event.kind === 'tool_call');
    expect(toolEvent?.usage).toMatchObject({ inputTokens: 10, outputTokens: 2 });
    const reasoning = transcript.events.filter((event) => event.kind === 'reasoning');
    expect(reasoning).toHaveLength(2);
    expect(reasoning[0]?.usage).toMatchObject({ inputTokens: 10, outputTokens: 2 });
    expect(reasoning[1]?.usage).toEqual({});
  });

  it('parses Copilot events.jsonl into user/assistant/tool spans', () => {
    const sessionId = '655593fc-710e-4222-8b47-2a04f597c803';
    const text = [
      JSON.stringify({
        type: 'session.start',
        data: {
          sessionId,
          copilotVersion: '1.0.121',
          selectedModel: 'deepseek-v4.1-flash-1214',
          context: { cwd: '/work' },
        },
        id: 'e0',
        timestamp: '2026-12-23T17:37:25.225Z',
        parentId: null,
      }),
      JSON.stringify({
        type: 'user.message',
        data: { content: 'Run echo.' },
        id: 'e1',
        timestamp: '2026-12-23T17:37:25.348Z',
        parentId: 'e0',
      }),
      JSON.stringify({
        type: 'assistant.message',
        data: {
          content: '',
          model: 'deepseek-v4.1-flash-1214',
          toolRequests: [
            { toolCallId: 'call_copilot_1', name: 'bash', arguments: { command: 'echo OK' } },
          ],
        },
        id: 'e2',
        timestamp: '2026-12-23T17:37:27.140Z',
        parentId: 'e1',
      }),
      JSON.stringify({
        type: 'tool.execution_start',
        data: {
          toolCallId: 'call_copilot_1',
          toolName: 'bash',
          arguments: { command: 'echo OK' },
        },
        id: 'e3',
        timestamp: '2026-12-23T17:37:27.147Z',
        parentId: 'e2',
      }),
      JSON.stringify({
        type: 'tool.execution_complete',
        data: {
          toolCallId: 'call_copilot_1',
          success: true,
          result: { content: 'OK' },
        },
        id: 'e4',
        timestamp: '2026-12-23T17:37:27.409Z',
        parentId: 'e3',
      }),
      JSON.stringify({
        type: 'assistant.message',
        data: {
          content: 'OK',
          reasoningText: 'The command succeeded.',
          model: 'deepseek-v4.1-flash-1214',
        },
        id: 'e5',
        timestamp: '2026-12-23T17:37:28.653Z',
        parentId: 'e4',
      }),
    ].join('\n');
    const filePath = `/Users/test-user/.copilot/session-state/${sessionId}/events.jsonl`;
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath })).toEqual({
      source: 'copilot',
      format: 'copilot-jsonl',
    });
    expect(transcript.source).toBe('copilot');
    expect(transcript.sessionId).toBe(sessionId);
    expect(transcript.conversationId).toBe(`copilot:${sessionId}`);
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'tool_call',
      'tool_result',
      'reasoning',
      'message',
    ]);
    expect(transcript.events[1]).toMatchObject({
      toolName: 'bash',
      toolCallId: 'call_copilot_1',
      toolArguments: { command: 'echo OK' },
    });
    expect(transcript.events[2]).toMatchObject({
      toolName: 'bash',
      toolCallId: 'call_copilot_1',
      text: 'OK',
      status: 'ok',
    });
    expect(transcript.cwd).toBe('/work');
    expect(transcript.startedAtMs).toBe(Date.parse('2026-12-23T17:37:25.348Z'));
    expect(spans.find((span) => span.name === 'GitHub Copilot CLI session')).toBeTruthy();
    expect(spans.find((span) => span.name === 'call bash')).toBeTruthy();
  });

  it('attributes MiniMax Claude-compatible snapshots to minimax instead of claude-code', () => {
    const sessionId = 'mvs_e9db2e345972486cb74d2c58a55c25a7';
    const text = [
      JSON.stringify({
        uuid: 'm1',
        parentUuid: null,
        sessionId,
        timestamp: '2026-12-24T00:00:00.000Z',
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'Run echo.' }] },
      }),
      JSON.stringify({
        uuid: 'm2',
        parentUuid: 'm1',
        sessionId,
        timestamp: '2026-12-24T00:00:01.000Z',
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Running.' },
            { type: 'tool_use', id: 'toolu_mm', name: 'bash', input: { command: 'echo OK' } },
          ],
        },
      }),
      JSON.stringify({
        uuid: 'm3',
        parentUuid: 'm2',
        sessionId,
        timestamp: '2026-12-24T00:00:02.000Z',
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_mm',
              content: [{ type: 'text', text: 'OK' }],
            },
          ],
        },
      }),
    ].join('\n');
    const filePath = '/var/folders/x/T/minimax-plugin-hooks/transcripts/abc123.compatible.jsonl';
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath })).toEqual({
      source: 'minimax',
      format: 'minimax-compatible-jsonl',
    });
    expect(transcript.source).toBe('minimax');
    expect(transcript.conversationId).toBe(`minimax:${sessionId}`);
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'tool_result',
    ]);
    expect(transcript.events[2]?.toolName).toBe('bash');
    expect(transcript.events[3]).toMatchObject({ toolCallId: 'toolu_mm', text: 'OK' });
    expect(spans.find((span) => span.name === 'MiniMax Code session')).toBeTruthy();
    expect(spans.find((span) => span.name === 'call bash')).toBeTruthy();
  });

  it('uses the payload fallback session id and synthetic timestamps for ZCode snapshots', () => {
    const text = JSON.stringify({
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'Run echo.' }],
      },
    });
    const filePath = '/var/folders/x/T/zcode-hook-abc/transcript.jsonl';
    const transcript = parseAgentTranscript({
      text,
      filePath,
      fallbackSessionId: 'sess_zcode_1',
    });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(detectAgentTranscriptFormat({ text, filePath }).source).toBe('generic');
    expect(transcript.source).toBe('generic');
    expect(transcript.sessionId).toBe('sess_zcode_1');
    expect(transcript.conversationId).toBe('generic:sess_zcode_1');
    expect(transcript.startedAtMs).toBeGreaterThan(0);
    expect(transcript.events[0]?.timestampMs).toBeGreaterThan(0);
    expect(spans.every((span) => span.conversation_id === 'generic:sess_zcode_1')).toBe(true);
    expect(spans.every((span) => span.trace_id === transcript.traceId)).toBe(true);
  });

  it('synthesizes positive timestamps for Pi transcripts without visible times', () => {
    const text = [
      JSON.stringify({
        type: 'message',
        id: 'p1',
        parentId: null,
        message: { role: 'user', content: 'Inspect the repo.' },
      }),
      JSON.stringify({
        type: 'message',
        id: 'p2',
        parentId: 'p1',
        message: {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'toolu_pi', name: 'bash', arguments: { command: 'ls' } },
          ],
        },
      }),
    ].join('\n');
    const transcript = parseAgentTranscript({
      text,
      filePath: '/Users/test-user/.pi/agent/sessions/-repo/pi-session-undated.jsonl',
    });

    expect(transcript.source).toBe('pi');
    expect(transcript.conversationId).toBe('pi:pi-session-undated');
    expect(transcript.events.map((event) => event.kind)).toEqual(['message', 'tool_call']);
    expect(transcript.events[1]?.toolName).toBe('bash');
    expect(transcript.startedAtMs).toBeGreaterThan(0);
    const times = transcript.events.map((event) => event.timestampMs ?? 0);
    expect(times.every((time) => time > 0)).toBe(true);
    expect(times[1]).toBeGreaterThan(times[0]!);
  });
});

describe('Antigravity tool results and user text cleaning', () => {
  it('parses GENERIC tool results, links them to the call, and strips XML metadata', () => {
    const text = [
      JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-23T18:56:50Z',
        content:
          '<USER_REQUEST>\nRun echo OK.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n{"cwd":"/work"}\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nThe user changed setting Model Selection.\n</USER_SETTINGS_CHANGE>',
      }),
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-23T18:56:51Z',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo OK' } }],
      }),
      JSON.stringify({
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        exit_code: 0,
        created_at: '2026-12-23T18:56:52Z',
        content: 'Command exited with code 0.\n\nCommand output:\nOK',
      }),
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-23T18:56:53Z',
        content: 'OK',
      }),
    ].join('\n');
    const filePath =
      '/Users/test-user/.gemini/antigravity-cli/brain/conv-generic/.system_generated/logs/transcript.jsonl';
    const transcript = parseAgentTranscript({ text, filePath });
    const spans = projectAgentTranscriptToSpans(transcript);

    expect(transcript.source).toBe('antigravity');
    expect(transcript.conversationId).toBe('antigravity:conv-generic');
    expect(transcript.events.map((event) => event.kind)).toEqual([
      'message',
      'tool_call',
      'tool_result',
      'message',
    ]);
    expect(transcript.events[0]?.text).toBe('Run echo OK.');
    expect(transcript.events[2]).toMatchObject({
      toolName: 'run_command',
      toolCallId: transcript.events[1]?.toolCallId,
      status: 'ok',
    });
    expect(transcript.events[2]?.text).toContain('OK');
    const callSpan = spans.find((span) => span.name === 'call run_command')!;
    const resultSpan = spans.find((span) => span.name?.startsWith('result '))!;
    expect(resultSpan.parent_span_id).toBe(callSpan.span_id);
    expect(spans.find((span) => span.name === 'Antigravity session')).toBeTruthy();
  });

  it('marks denied Antigravity GENERIC tool results as errors', () => {
    const text = [
      JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-23T18:58:15Z',
        content: '<USER_REQUEST>Run blocked command.</USER_REQUEST>',
      }),
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-23T18:58:16Z',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo BLOCK' } }],
      }),
      JSON.stringify({
        source: 'MODEL',
        type: 'GENERIC',
        status: 'ERROR',
        error: 'tool call denied by pre-tool hook: blocked',
        created_at: '2026-12-23T18:58:17Z',
        content: 'Encountered error in step execution: blocked',
      }),
    ].join('\n');
    const transcript = parseAgentTranscript({
      text,
      filePath:
        '/Users/test-user/.gemini/antigravity-cli/brain/conv-deny/.system_generated/logs/transcript.jsonl',
    });
    const result = transcript.events.find((event) => event.kind === 'tool_result');
    expect(result).toMatchObject({
      toolName: 'run_command',
      status: 'error',
      toolCallId: transcript.events.find((event) => event.kind === 'tool_call')?.toolCallId,
    });
  });
});
