import type { GatewayAttempt } from '../../../attempt/types.js';
import type { GatewayProviderEndpoint } from '../../types.js';

type JsonObject = Record<string, unknown>;
type AttemptOverrides = Partial<GatewayAttempt> & { model?: string | null };

/** Pure request/response samples for this vendor translator test; the matching
 * assertion callbacks live in translator.test.ts. */
export interface TranslationCase {
  name: string;
  provider: string;
  endpoint: GatewayProviderEndpoint;
  translated: boolean;
  attempt: AttemptOverrides;
  request: { url?: string; headers?: HeadersInit; body: JsonObject };
  expectedPrepared: {
    url: string;
    responseShape?: string;
    headers?: Record<string, string>;
    body?: JsonObject;
  };
  providerResponse?: { status?: number; headers?: HeadersInit; body: JsonObject | string };
}

/** Anthropic Messages fixtures: chat, Responses bridging, multimodal tool turns and SSE. */
export const anthropicTranslationFixtures: TranslationCase[] = [
  {
    name: 'anthropic translates chat completions requests and responses',
    provider: 'anthropic',
    endpoint: 'chat-completions',
    translated: true,
    attempt: {
      model: 'claude-3-5-sonnet-latest',
      requestedModel: 'anthropic/claude-3-5-sonnet-latest',
      path: '/chat/completions',
    },
    request: {
      body: {
        model: 'anthropic/claude-3-5-sonnet-latest',
        messages: [
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'Hello' },
        ],
        max_tokens: 123,
      },
    },
    expectedPrepared: {
      url: 'https://api.anthropic.com/v1/messages',
      responseShape: 'openai',
      headers: { 'x-api-key': 'sk-test', 'anthropic-version': '2023-06-01' },
      body: {
        model: 'claude-3-5-sonnet-latest',
        messages: [{ role: 'user', content: 'Hello' }],
        system: 'Be concise.',
        max_tokens: 123,
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        id: 'msg_anthropic',
        model: 'claude-3-5-sonnet-latest',
        content: [{ type: 'text', text: 'Hi' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 5, cache_read_input_tokens: 1, output_tokens: 2 },
      },
    },
  },
  {
    name: 'anthropic translates responses API to messages and back',
    provider: 'anthropic',
    endpoint: 'responses',
    translated: true,
    attempt: {
      model: 'claude-3-5-haiku-latest',
      requestedModel: 'anthropic/claude-3-5-haiku-latest',
      path: '/responses',
    },
    request: {
      url: 'https://provon.test/gateway/v1/responses',
      body: {
        model: 'anthropic/claude-3-5-haiku-latest',
        instructions: 'Answer briefly.',
        input: 'Hello',
        max_output_tokens: 64,
      },
    },
    expectedPrepared: {
      url: 'https://api.anthropic.com/v1/messages',
      responseShape: 'openai',
      body: {
        model: 'claude-3-5-haiku-latest',
        messages: [{ role: 'user', content: 'Hello' }],
        system: 'Answer briefly.',
        max_tokens: 64,
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        id: 'msg_response',
        model: 'claude-3-5-haiku-latest',
        content: [{ type: 'text', text: 'Hi' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 4, output_tokens: 2 },
      },
    },
  },
  {
    name: 'anthropic translates multimodal tool-use chat requests and responses',
    provider: 'anthropic',
    endpoint: 'chat-completions',
    translated: true,
    attempt: {
      model: 'claude-3-5-sonnet-latest',
      requestedModel: 'anthropic/claude-3-5-sonnet-latest',
      path: '/chat/completions',
    },
    request: {
      body: {
        model: 'anthropic/claude-3-5-sonnet-latest',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Lookup this screenshot.' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
            ],
          },
          {
            role: 'assistant',
            content: 'I need a lookup.',
            tool_calls: [
              {
                id: 'call_lookup',
                type: 'function',
                function: { name: 'lookup', arguments: '{"q":"hello"}' },
              },
            ],
          },
          {
            role: 'tool',
            tool_call_id: 'call_lookup',
            content: '{"answer":"world"}',
          },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: 'lookup',
              description: 'Lookup a value',
              parameters: {
                type: 'object',
                properties: { q: { type: 'string' } },
                required: ['q'],
              },
            },
          },
        ],
        tool_choice: { type: 'function', function: { name: 'lookup' } },
        parallel_tool_calls: false,
        max_tokens: 64,
      },
    },
    expectedPrepared: {
      url: 'https://api.anthropic.com/v1/messages',
      responseShape: 'openai',
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        id: 'msg_tool',
        model: 'claude-3-5-sonnet-latest',
        content: [
          { type: 'text', text: 'I will check.' },
          { type: 'tool_use', id: 'toolu_lookup', name: 'lookup', input: { q: 'hello' } },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 10, output_tokens: 4 },
      },
    },
  },
  {
    name: 'anthropic translates streaming messages to OpenAI chunks',
    provider: 'anthropic',
    endpoint: 'chat-completions',
    translated: true,
    attempt: {
      model: 'claude-3-5-sonnet-latest',
      requestedModel: 'anthropic/claude-3-5-sonnet-latest',
      path: '/chat/completions',
    },
    request: {
      body: {
        model: 'anthropic/claude-3-5-sonnet-latest',
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true,
      },
    },
    expectedPrepared: {
      url: 'https://api.anthropic.com/v1/messages',
      responseShape: 'openai',
      body: {
        model: 'claude-3-5-sonnet-latest',
        messages: [{ role: 'user', content: 'Hello' }],
        max_tokens: 1024,
        stream: true,
      },
    },
    providerResponse: {
      headers: { 'content-type': 'text/event-stream' },
      body:
        'data: {"type":"message_start","message":{"id":"msg_stream","model":"claude-3-5-sonnet-latest","usage":{"input_tokens":5}}}\n\n' +
        'data: {"type":"content_block_delta","delta":{"text":"Hi"}}\n\n' +
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n' +
        'data: {"type":"message_stop"}\n\n',
    },
  },
];
