import { describe, expect, it } from 'vitest';
import { extractRequestMetadata, extractResponseMetadata } from './metadata.js';

describe('Gateway metadata extraction', () => {
  it('extracts OpenAI responses request and response metadata', () => {
    const request = extractRequestMetadata(
      JSON.stringify({
        model: 'openai/gpt-5-mini',
        instructions: 'Be concise.',
        input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }],
        max_output_tokens: 64,
      }),
    );

    expect(request.requestModel).toBe('openai/gpt-5-mini');
    expect(request.requestGenAI).toMatchObject({
      maxTokens: 64,
      systemInstructions: [{ type: 'text', content: 'Be concise.' }],
      inputMessages: [{ role: 'user', parts: [{ type: 'input_text', content: 'Hello' }] }],
    });

    const response = extractResponseMetadata(
      'openai',
      JSON.stringify({
        id: 'resp_1',
        model: 'gpt-5-mini',
        status: 'completed',
        output: [
          {
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'Hi' }],
          },
        ],
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      }),
      'gpt-5-mini',
    );

    expect(response).toMatchObject({
      responseModel: 'gpt-5-mini',
      responseId: 'resp_1',
      finishReasons: ['completed'],
      usage: { inputTokens: 3, outputTokens: 2 },
      responseGenAI: {
        outputMessages: [
          {
            role: 'assistant',
            parts: [{ type: 'output_text', content: 'Hi' }],
            finish_reason: 'completed',
          },
        ],
      },
    });
  });

  it('extracts OpenAI Responses streaming output and nested metadata', () => {
    const events = [
      {
        type: 'response.created',
        response: {
          id: 'resp_stream_1',
          model: 'gpt-5-mini',
          status: 'in_progress',
          output: [],
        },
      },
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'Hi from stream' }],
        },
      },
      {
        type: 'response.completed',
        response: {
          id: 'resp_stream_1',
          model: 'gpt-5-mini',
          status: 'completed',
          output: [
            {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Hi from stream' }],
            },
          ],
          usage: { input_tokens: 4, output_tokens: 3, total_tokens: 7 },
        },
      },
    ]
      .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join('');

    expect(extractResponseMetadata('openai', events, 'fallback-model')).toMatchObject({
      responseModel: 'gpt-5-mini',
      responseId: 'resp_stream_1',
      finishReasons: ['completed'],
      usage: { inputTokens: 4, outputTokens: 3 },
      responseGenAI: {
        outputMessages: [
          {
            role: 'assistant',
            parts: [{ type: 'output_text', content: 'Hi from stream' }],
            finish_reason: 'completed',
          },
        ],
      },
      stream: true,
    });
  });

  it('extracts Responses output items when a stream has no terminal response snapshot', () => {
    const events = [
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: {
          id: 'call_1',
          type: 'function_call',
          call_id: 'call_lookup',
          name: 'lookup',
          arguments: '{"id":"123"}',
          status: 'completed',
        },
      },
    ]
      .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join('');

    expect(extractResponseMetadata('openai', events).responseGenAI).toEqual({
      outputMessages: [
        {
          role: 'assistant',
          parts: [
            { type: 'tool_call', id: 'call_lookup', name: 'lookup', arguments: { id: '123' } },
          ],
          finish_reason: 'completed',
        },
      ],
    });
  });

  it('drops over-depth tool definitions without recursing through the request body', () => {
    const metadata = extractRequestMetadata(
      `{"model":"gpt-test","tools":[${nestedObjectJson(20_000)}]}`,
    );

    expect(metadata.requestModel).toBe('gpt-test');
    expect(metadata.requestGenAI?.toolDefinitions).toBeUndefined();
  });

  it('drops over-depth response content parts without recursing through provider responses', () => {
    const metadata = extractResponseMetadata(
      'openai',
      `{"id":"resp_1","model":"gpt-test","choices":[{"message":{"role":"assistant","content":[${nestedObjectJson(
        20_000,
      )}]}}]}`,
      'gpt-test',
    );

    expect(metadata.responseModel).toBe('gpt-test');
    expect(metadata.responseGenAI?.outputMessages).toEqual([{ role: 'assistant' }]);
  });
});

function nestedObjectJson(depth: number): string {
  return '{"a":'.repeat(depth) + '0' + '}'.repeat(depth);
}
