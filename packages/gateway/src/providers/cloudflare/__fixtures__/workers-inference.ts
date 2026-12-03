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

/** Cloudflare Workers AI fixtures: chat, Responses bridging, embeddings, images and SSE. */
export const cloudflareTranslationFixtures: TranslationCase[] = [
  {
    name: 'cloudflare workers ai translates chat completions requests and responses',
    provider: 'cloudflare',
    endpoint: 'chat-completions',
    translated: true,
    attempt: {
      model: '@cf/meta/llama-3.1-8b-instruct',
      requestedModel: 'cloudflare/@cf/meta/llama-3.1-8b-instruct',
      path: '/chat/completions',
      upstream: {
        provider: 'cloudflare',
        apiKey: 'cf-token',
        authType: 'byok',
        baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run',
      },
    },
    request: {
      body: {
        model: 'cloudflare/@cf/meta/llama-3.1-8b-instruct',
        messages: [
          { role: 'developer', content: 'Be concise.' },
          { role: 'user', content: 'Hello' },
        ],
        max_completion_tokens: 64,
      },
    },
    expectedPrepared: {
      url: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run/%40cf/meta/llama-3.1-8b-instruct',
      responseShape: 'openai',
      headers: { authorization: 'Bearer cf-token' },
      body: {
        messages: [
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'Hello' },
        ],
        max_tokens: 64,
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        result: { response_text: 'Hi' },
        success: true,
        errors: [],
        messages: [],
      },
    },
  },
  {
    name: 'cloudflare workers ai translates responses API through chat',
    provider: 'cloudflare',
    endpoint: 'responses',
    translated: true,
    attempt: {
      model: '@cf/meta/llama-3.1-8b-instruct',
      requestedModel: 'cloudflare/@cf/meta/llama-3.1-8b-instruct',
      path: '/responses',
      upstream: {
        provider: 'cloudflare',
        apiKey: 'cf-token',
        authType: 'byok',
        baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run',
      },
    },
    request: {
      url: 'https://provon.test/gateway/v1/responses',
      body: {
        model: 'cloudflare/@cf/meta/llama-3.1-8b-instruct',
        instructions: 'Use short answers.',
        input: 'Hello',
        max_output_tokens: 64,
      },
    },
    expectedPrepared: {
      url: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run/%40cf/meta/llama-3.1-8b-instruct',
      responseShape: 'openai',
      body: {
        messages: [
          { role: 'system', content: 'Use short answers.' },
          { role: 'user', content: 'Hello' },
        ],
        max_tokens: 64,
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        result: { response: 'Hi' },
        success: true,
        errors: [],
        messages: [],
      },
    },
  },
  {
    name: 'cloudflare workers ai translates embeddings requests and responses',
    provider: 'cloudflare',
    endpoint: 'embeddings',
    translated: true,
    attempt: {
      model: '@cf/baai/bge-base-en-v1.5',
      requestedModel: 'cloudflare/@cf/baai/bge-base-en-v1.5',
      path: '/embeddings',
      upstream: {
        provider: 'cloudflare',
        apiKey: 'cf-token',
        authType: 'byok',
        baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run',
      },
    },
    request: {
      url: 'https://provon.test/gateway/v1/embeddings',
      body: {
        model: 'cloudflare/@cf/baai/bge-base-en-v1.5',
        input: ['hello', 'world'],
      },
    },
    expectedPrepared: {
      url: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run/%40cf/baai/bge-base-en-v1.5',
      responseShape: 'openai',
      body: { text: ['hello', 'world'] },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        result: {
          shape: [2, 2],
          data: [
            [0.1, 0.2],
            [0.3, 0.4],
          ],
        },
        success: true,
        errors: [],
        messages: [],
      },
    },
  },
  {
    name: 'cloudflare workers ai translates image generation requests and responses',
    provider: 'cloudflare',
    endpoint: 'image-generations',
    translated: true,
    attempt: {
      model: '@cf/black-forest-labs/flux-1-schnell',
      requestedModel: 'cloudflare/@cf/black-forest-labs/flux-1-schnell',
      path: '/images/generations',
      upstream: {
        provider: 'cloudflare',
        apiKey: 'cf-token',
        authType: 'byok',
        baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run',
      },
    },
    request: {
      url: 'https://provon.test/gateway/v1/images/generations',
      body: {
        model: 'cloudflare/@cf/black-forest-labs/flux-1-schnell',
        prompt: 'A minimal dashboard',
        negative_prompt: 'noise',
        size: '1024x768',
        steps: 4,
        seed: 7,
      },
    },
    expectedPrepared: {
      url: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run/%40cf/black-forest-labs/flux-1-schnell',
      responseShape: 'openai',
      body: {
        prompt: 'A minimal dashboard',
        negative_prompt: 'noise',
        num_steps: 4,
        height: 768,
        width: 1024,
        seed: 7,
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        result: { image: 'base64-image' },
        success: true,
        errors: [],
        messages: [],
      },
    },
  },
  {
    name: 'cloudflare workers ai translates response_text stream chunks',
    provider: 'cloudflare',
    endpoint: 'chat-completions',
    translated: true,
    attempt: {
      model: '@cf/nvidia/nemotron-mini-4b-instruct',
      requestedModel: 'cloudflare/@cf/nvidia/nemotron-mini-4b-instruct',
      path: '/chat/completions',
      upstream: {
        provider: 'cloudflare',
        apiKey: 'cf-token',
        authType: 'byok',
        baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run',
      },
    },
    request: {
      body: {
        model: 'cloudflare/@cf/nvidia/nemotron-mini-4b-instruct',
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true,
      },
    },
    expectedPrepared: {
      url: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run/%40cf/nvidia/nemotron-mini-4b-instruct',
      responseShape: 'openai',
      body: {
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true,
      },
    },
    providerResponse: {
      headers: { 'content-type': 'text/event-stream' },
      body:
        'data: {"response_text":"Hel"}\n\n' +
        'data: {"response_text":"lo"}\n\n' +
        'data: [DONE]\n\n',
    },
  },
];
