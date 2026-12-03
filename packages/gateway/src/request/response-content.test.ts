import { describe, expect, it } from 'vitest';
import {
  responseContent,
  rewriteResponseContent,
  responseContentTransform,
  GatewayResponseContentAccumulator,
} from './response-content.js';

const encode = (text: string) => new TextEncoder().encode(text);
describe('response content extraction', () => {
  it('assembles Messages tool JSON without appending it to the initial empty object', () => {
    const acc = new GatewayResponseContentAccumulator();
    acc.append(
      responseContent('messages', {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 't', name: 'lookup', input: {} },
      }),
    );
    expect(acc.content[0]?.text).toBe('{}');
    for (const partial_json of ['{"q":', '"text"}'])
      acc.append(
        responseContent('messages', {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'input_json_delta', partial_json },
        }),
      );
    expect(acc.content[0]).toMatchObject({ text: '{"q":"text"}', toolName: 'lookup', toolId: 't' });
  });
  it('extracts chat text parts without inspecting image or response metadata', () => {
    const fields = responseContent('chat-completions', {
      model: 'metadata',
      choices: [
        {
          message: {
            content: [
              { type: 'text', text: 'answer' },
              { type: 'image_url', image_url: { url: 'image' } },
            ],
          },
        },
      ],
    });
    expect(fields).toMatchObject([
      { text: 'answer', location: { path: '/choices/0/message/content/0/text' } },
    ]);
    expect(fields).toHaveLength(1);
  });
  it('separates chat choices and tool calls with identical indexes', () => {
    const acc = new GatewayResponseContentAccumulator();
    for (const part of ['first', 'second'])
      acc.append(
        responseContent('chat-completions', {
          choices: [0, 1].map((index) => ({
            index,
            delta: { content: part, tool_calls: [{ index: 0, function: { arguments: part } }] },
          })),
        }),
      );
    expect(acc.content.map((item) => item.text)).toEqual([
      'firstsecond',
      'firstsecond',
      'firstsecond',
      'firstsecond',
    ]);
    expect(new Set(acc.content.map((item) => item.key)).size).toBe(4);
  });
  it('preserves tool identity and replaces completed arguments instead of duplicating them', () => {
    const acc = new GatewayResponseContentAccumulator();
    for (const event of [
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'function_call', call_id: 'c', name: 'lookup', arguments: '' },
      },
      { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"q":"x"}' },
      { type: 'response.function_call_arguments.done', output_index: 0, arguments: '{"q":"x"}' },
    ])
      acc.append(responseContent('responses', event));
    expect(acc.content).toMatchObject([{ text: '{"q":"x"}', toolName: 'lookup', toolId: 'c' }]);
  });
  it('preserves all metadata and safely writes object-valued Anthropic tool input', () => {
    const body = {
      id: 'm',
      model: 'unmodified',
      content: [{ type: 'tool_use', name: 'lookup', input: { email: 'a@example.com' } }],
      usage: { input_tokens: 10 },
    };
    const rewritten = JSON.parse(
      rewriteResponseContent(JSON.stringify(body), 'messages', [
        { location: { path: '/content/0/input' }, text: '{"email":"masked"}' },
      ]),
    );
    expect(rewritten).toEqual({
      ...body,
      content: [{ ...body.content[0], input: { email: 'masked' } }],
    });
  });
});
describe('response content stream delivery', () => {
  it('rejects malformed data events instead of approving an empty sample', async () => {
    const stream = new Response('data: {invalid}\n\n').body!.pipeThrough(
      responseContentTransform('responses', async () => [], 4096),
    );
    await expect(new Response(stream).text()).rejects.toThrow('response_event_invalid_json');
  });
  it('preserves event framing, unicode and trailing data with arbitrary byte partitions', async () => {
    const text =
      'event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","delta":"你好"}\r\n\r\ndata: [DONE]';
    const bytes = encode(text);
    const observed: string[] = [];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    });
    const output = stream.pipeThrough(
      responseContentTransform(
        'responses',
        async (content) => {
          observed.push(...content.map((item) => item.text));
          return [];
        },
        4096,
      ),
    );
    expect(await new Response(output).text()).toBe(text);
    expect(observed).toEqual(['你好']);
  });
  it('flushes and rewrites a final event with no blank line at EOF', async () => {
    const text = 'data: {"choices":[{"delta":{"content":"hello"}}]}';
    const stream = new Response(text).body!.pipeThrough(
      responseContentTransform(
        'chat-completions',
        async (content) => content.map((item) => ({ location: item.location, text: 'rewritten' })),
        4096,
      ),
    );
    expect(await new Response(stream).text()).toBe(text.replace('hello', 'rewritten'));
  });
  it('fails a pending event above the byte cap without delivering it', async () => {
    const stream = new Response('data: ' + 'x'.repeat(100)).body!.pipeThrough(
      responseContentTransform('responses', async () => [], 32),
    );
    await expect(new Response(stream).text()).rejects.toThrow('response_event_too_large');
  });
});
