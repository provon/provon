import { describe, expect, it } from 'vitest';
import {
  contentText,
  detectToolExchangeProtocol,
  extractToolExchange,
  windowToolCalls,
} from './tool-exchange.js';

const chatBody = {
  messages: [
    { role: 'user', content: 'book a flight' },
    {
      role: 'assistant',
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'search_flights', arguments: '{"city":"SFO"}' },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'call_1', name: 'search_flights', content: 'SFO->NYC $300' },
  ],
};

const responsesBody = {
  input: [
    { role: 'user', content: [{ type: 'input_text', text: 'book a flight' }] },
    {
      type: 'function_call',
      call_id: 'call_1',
      name: 'search_flights',
      arguments: '{"city":"SFO"}',
    },
    { type: 'function_call_output', call_id: 'call_1', output: 'SFO->NYC $300' },
  ],
};

const messagesBody = {
  system: 'be helpful',
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'book a flight' }] },
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'call_1', name: 'search_flights', input: { city: 'SFO' } }],
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'call_1',
          content: [{ type: 'text', text: 'SFO->NYC $300' }],
        },
      ],
    },
  ],
};

describe('extractToolExchange', () => {
  it('extracts semantically equivalent calls and results from all three protocols', () => {
    for (const [label, body] of [
      ['chat', chatBody],
      ['responses', responsesBody],
      ['anthropic', messagesBody],
    ] as const) {
      const exchange = extractToolExchange(body);
      expect(exchange.calls).toHaveLength(1);
      expect(exchange.results).toHaveLength(1);
      const call = exchange.calls[0]!;
      expect(call.name).toBe('search_flights');
      expect(call.argumentsValue).toEqual({ city: 'SFO' });
      expect(call.callId).toBe('call_1');
      const result = exchange.results[0]!;
      expect(result.callId).toBe('call_1');
      expect(result.text).toBe('SFO->NYC $300');
      expect(label).toBeTruthy();
    }
  });

  it('detects protocol from body shape', () => {
    expect(detectToolExchangeProtocol(responsesBody)).toBe('responses');
    expect(detectToolExchangeProtocol(messagesBody)).toBe('messages');
    expect(detectToolExchangeProtocol(chatBody)).toBe('chat-completions');
  });

  it('detects Anthropic bodies without a system field from tool blocks', () => {
    const body = {
      messages: [
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'A' }] },
      ],
    };
    expect(detectToolExchangeProtocol(body)).toBe('messages');
  });

  it('parses arguments object when a protocol carries it unstringified', () => {
    const exchange = extractToolExchange({
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'c', name: 't', input: { n: 2 } }],
        },
      ],
      system: null,
    });
    expect(exchange.protocol).toBe('messages');
    expect(exchange.calls[0]?.argumentsValue).toEqual({ n: 2 });
    expect(exchange.calls[0]?.argumentsText).toBe(JSON.stringify({ n: 2 }));
  });

  it('keeps raw arguments text when they are not JSON', () => {
    const exchange = extractToolExchange({
      messages: [
        {
          role: 'assistant',
          tool_calls: [{ function: { name: 'shell', arguments: 'ls -la' } }],
        },
      ],
    });
    expect(exchange.calls[0]?.argumentsValue).toBe('ls -la');
    expect(exchange.calls[0]?.argumentsText).toBe('ls -la');
  });

  it('collects multiple calls/blocks in one entry in document order', () => {
    const body = {
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'a', name: 'a', input: {} },
            { type: 'tool_use', id: 'b', name: 'b', input: {} },
          ],
        },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'A' }] },
      ],
    };
    const exchange = extractToolExchange(body);
    expect(exchange.calls.map((call) => call.name)).toEqual(['a', 'b']);
    expect(exchange.results[0]).toMatchObject({ callId: 'a', text: 'A' });
  });

  it('records Anthropic is_error and result locations', () => {
    const exchange = extractToolExchange({
      messages: [
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: 'boom' }],
        },
      ],
    });
    expect(exchange.results[0]?.isError).toBe(true);
    expect(exchange.results[0]?.location).toEqual({
      kind: 'messages-block',
      messageIndex: 0,
      blockIndex: 0,
    });
  });

  it('never throws on non-tool, malformed, or empty bodies', () => {
    expect(extractToolExchange(null).calls).toEqual([]);
    expect(extractToolExchange({ messages: 'nope' }).results).toEqual([]);
    expect(extractToolExchange({ messages: [{ role: 'tool' }] }).results[0]?.text).toBe('');
    expect(extractToolExchange({ input: [{ type: 'function_call' }] }).calls).toEqual([]);
  });

  it('windows calls and results by container entries consistently', () => {
    const body = {
      messages: Array.from({ length: 5 }, (_, index) => ({
        role: 'assistant',
        tool_calls: [{ id: `c${index}`, function: { name: `t${index}`, arguments: '{}' } }],
      })),
    };
    const exchange = extractToolExchange(body);
    expect(windowToolCalls(exchange, 2).map((call) => call.name)).toEqual(['t3', 't4']);
    expect(windowToolCalls(exchange, 0)).toEqual([]);
  });
});

describe('contentText', () => {
  it('decodes strings, text-part arrays and objects', () => {
    expect(contentText('plain')).toBe('plain');
    expect(contentText([{ type: 'text', text: 'a' }, { type: 'image' }, { text: 'b' }])).toBe(
      'a\nb',
    );
    expect(contentText({ ok: true })).toBe(JSON.stringify({ ok: true }));
    expect(contentText(null)).toBe('');
  });
});
