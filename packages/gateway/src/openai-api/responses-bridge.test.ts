import { describe, expect, it } from 'vitest';
import { mapChatCompletionStreamToResponses } from './responses-bridge.js';

describe('Chat Completions to Responses streaming bridge', () => {
  it('maps tool-call deltas without emitting an empty assistant message', async () => {
    const source = [
      chatChunk({ role: 'assistant', content: '' }),
      chatChunk({
        tool_calls: [
          {
            index: 0,
            id: 'call_lookup',
            type: 'function',
            function: { name: 'lookup', arguments: '{"id":' },
          },
        ],
      }),
      chatChunk({
        tool_calls: [{ index: 0, function: { arguments: '"123"}' } }],
      }),
      chatChunk({}, 'tool_calls'),
    ]
      .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
      .join('')
      .concat('data: [DONE]\n\n');

    const response = mapChatCompletionStreamToResponses(
      new Response(source, { headers: { 'content-type': 'text/event-stream' } }),
      'test-model',
    );
    const events = (await response.text())
      .split(/\r?\n\r?\n/)
      .map((block) => block.match(/^data: (.+)$/m)?.[1])
      .filter((data): data is string => Boolean(data))
      .map((data) => JSON.parse(data) as Record<string, unknown>);
    const addedItems = events
      .filter((event) => event.type === 'response.output_item.added')
      .map((event) => event.item as Record<string, unknown>);
    const completed = events.find((event) => event.type === 'response.completed');

    expect(addedItems).toHaveLength(1);
    expect(addedItems[0]).toMatchObject({
      type: 'function_call',
      call_id: 'call_lookup',
      name: 'lookup',
    });
    expect(completed).toMatchObject({
      response: {
        status: 'completed',
        output: [
          {
            type: 'function_call',
            call_id: 'call_lookup',
            name: 'lookup',
            arguments: '{"id":"123"}',
          },
        ],
      },
    });
  });
});

function chatChunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
): Record<string, unknown> {
  return {
    id: 'chatcmpl_tools',
    object: 'chat.completion.chunk',
    created: 123,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}
