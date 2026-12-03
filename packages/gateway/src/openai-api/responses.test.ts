import { describe, expect, it } from 'vitest';
import { chatCompletionToResponsesBody, openAIResponsesToChatCompletion } from './responses.js';

describe('openAIResponsesToChatCompletion', () => {
  it('groups parallel function calls into one assistant turn before their tool results', () => {
    const converted = openAIResponsesToChatCompletion(
      JSON.stringify({
        model: 'custom/kimi-k2.7-code',
        input: [
          {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Inspect the project.' }],
          },
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'I will inspect it.' }],
          },
          {
            type: 'function_call',
            call_id: 'exec_command:0',
            name: 'exec_command',
            arguments: '{"cmd":"rg demo"}',
          },
          {
            type: 'function_call',
            call_id: 'exec_command:1',
            name: 'exec_command',
            arguments: '{"cmd":"rg seed"}',
          },
          {
            type: 'function_call_output',
            call_id: 'exec_command:0',
            output: 'demo.ts',
          },
          {
            type: 'function_call_output',
            call_id: 'exec_command:1',
            output: 'seed.ts',
          },
        ],
      }),
      null,
    );

    expect(converted.messages).toEqual([
      { role: 'user', content: 'Inspect the project.' },
      {
        role: 'assistant',
        content: 'I will inspect it.',
        tool_calls: [
          {
            id: 'exec_command:0',
            type: 'function',
            function: { name: 'exec_command', arguments: '{"cmd":"rg demo"}' },
          },
          {
            id: 'exec_command:1',
            type: 'function',
            function: { name: 'exec_command', arguments: '{"cmd":"rg seed"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'exec_command:0', content: 'demo.ts' },
      { role: 'tool', tool_call_id: 'exec_command:1', content: 'seed.ts' },
    ]);
  });

  it('maps a tool-only Chat Completion without an empty message output item', () => {
    const response = JSON.parse(
      chatCompletionToResponsesBody(
        JSON.stringify({
          id: 'chatcmpl_tools',
          model: 'test-model',
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_lookup',
                    type: 'function',
                    function: { name: 'lookup', arguments: '{"id":"123"}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        'test-model',
      ),
    ) as Record<string, unknown>;

    expect(response.output).toEqual([
      expect.objectContaining({
        type: 'function_call',
        call_id: 'call_lookup',
        name: 'lookup',
        arguments: '{"id":"123"}',
      }),
    ]);
  });
});

describe('stateless Responses bridge fields', () => {
  it('rejects stateful fields the stateless bridge cannot carry', () => {
    expect(() =>
      openAIResponsesToChatCompletion(
        JSON.stringify({
          model: 'kimi-2.7-code',
          input: 'Continue',
          previous_response_id: 'resp_previous',
        }),
        'kimi-2.7-code',
      ),
    ).toThrow(/does not support: previous_response_id/);
  });
});
