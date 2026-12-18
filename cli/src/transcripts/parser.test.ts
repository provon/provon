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
    expect(spans.find((span) => span.name === 'Pi Agent session')).toBeTruthy();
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
