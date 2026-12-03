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

/** Gemini generateContent fixtures: tools, tool call turns, Responses bridging and embeddings. */
export const geminiTranslationFixtures: TranslationCase[] = [
  {
    name: 'gemini translates chat completions tools and json mode',
    provider: 'gemini',
    endpoint: 'chat-completions',
    translated: true,
    attempt: {
      model: 'gemini-2.5-flash',
      requestedModel: 'gemini/gemini-2.5-flash',
      path: '/chat/completions',
    },
    request: {
      body: {
        model: 'gemini/gemini-2.5-flash',
        messages: [
          { role: 'system', content: 'Return JSON.' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Lookup hello' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
            ],
          },
        ],
        max_tokens: 64,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'answer',
            schema: {
              type: 'object',
              properties: { answer: { type: 'string' } },
              required: ['answer'],
            },
          },
        },
        tools: [
          {
            type: 'function',
            function: {
              name: 'lookup',
              description: 'Lookup a term',
              parameters: {
                type: 'object',
                properties: { q: { type: 'string' } },
                required: ['q'],
              },
            },
          },
        ],
      },
    },
    expectedPrepared: {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
      responseShape: 'openai',
      headers: { 'x-goog-api-key': 'sk-test' },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        candidates: [
          {
            content: { parts: [{ functionCall: { name: 'lookup', args: { q: 'hello' } } }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 7,
          candidatesTokenCount: 3,
          totalTokenCount: 10,
        },
      },
    },
  },
  {
    name: 'gemini translates OpenAI tool call turns into function parts',
    provider: 'gemini',
    endpoint: 'chat-completions',
    translated: true,
    attempt: {
      model: 'gemini-2.5-flash',
      requestedModel: 'gemini/gemini-2.5-flash',
      path: '/chat/completions',
    },
    request: {
      body: {
        model: 'gemini/gemini-2.5-flash',
        messages: [
          { role: 'user', content: 'Lookup hello' },
          {
            role: 'assistant',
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
            name: 'lookup',
            tool_call_id: 'call_lookup',
            content: '{"answer":"world"}',
          },
        ],
        tool_choice: { type: 'function', function: { name: 'lookup' } },
      },
    },
    expectedPrepared: {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
      responseShape: 'openai',
    },
  },
  {
    name: 'gemini translates responses API to generateContent and back',
    provider: 'gemini',
    endpoint: 'responses',
    translated: true,
    attempt: {
      model: 'gemini-2.5-flash',
      requestedModel: 'gemini/gemini-2.5-flash',
      path: '/responses',
    },
    request: {
      url: 'https://provon.test/gateway/v1/responses',
      body: {
        model: 'gemini/gemini-2.5-flash',
        instructions: 'Use short answers.',
        input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }],
        max_output_tokens: 64,
      },
    },
    expectedPrepared: {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
      responseShape: 'openai',
      body: {
        contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
        systemInstruction: { parts: [{ text: 'Use short answers.' }] },
        generationConfig: { maxOutputTokens: 64 },
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        candidates: [{ content: { parts: [{ text: 'Hi' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
      },
    },
  },
  {
    name: 'gemini translates embeddings requests and responses',
    provider: 'gemini',
    endpoint: 'embeddings',
    translated: true,
    attempt: {
      model: 'text-embedding-004',
      requestedModel: 'gemini/text-embedding-004',
      path: '/embeddings',
    },
    request: {
      url: 'https://provon.test/gateway/v1/embeddings',
      body: {
        model: 'gemini/text-embedding-004',
        input: ['hello', 'world'],
      },
    },
    expectedPrepared: {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:batchEmbedContents',
      responseShape: 'openai',
      body: {
        requests: [
          {
            model: 'models/text-embedding-004',
            content: { parts: [{ text: 'hello' }] },
          },
          {
            model: 'models/text-embedding-004',
            content: { parts: [{ text: 'world' }] },
          },
        ],
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        embeddings: [{ values: [0.1, 0.2] }, { values: [0.3, 0.4] }],
      },
    },
  },
];
