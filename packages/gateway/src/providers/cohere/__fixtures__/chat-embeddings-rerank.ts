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

/** Cohere v2 fixtures: chat, Responses bridging, embeddings and rerank. */
export const cohereTranslationFixtures: TranslationCase[] = [
  {
    name: 'cohere translates chat completions requests and responses',
    provider: 'cohere',
    endpoint: 'chat-completions',
    translated: true,
    attempt: {
      model: 'command-r-plus',
      requestedModel: 'cohere/command-r-plus',
      path: '/chat/completions',
    },
    request: {
      body: {
        model: 'cohere/command-r-plus',
        messages: [
          { role: 'system', content: 'Use short answers.' },
          { role: 'user', content: 'Hello' },
        ],
        top_p: 0.8,
      },
    },
    expectedPrepared: {
      url: 'https://api.cohere.ai/v1/chat',
      responseShape: 'openai',
      headers: { authorization: 'Bearer sk-test' },
      body: {
        model: 'command-r-plus',
        message: 'Hello',
        chat_history: [{ role: 'SYSTEM', message: 'Use short answers.' }],
        p: 0.8,
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        response_id: 'cohere-1',
        text: 'Hi',
        finish_reason: 'COMPLETE',
        meta: { tokens: { input_tokens: 4, output_tokens: 2 } },
      },
    },
  },
  {
    name: 'cohere translates responses API to chat and back',
    provider: 'cohere',
    endpoint: 'responses',
    translated: true,
    attempt: {
      model: 'command-r-plus',
      requestedModel: 'cohere/command-r-plus',
      path: '/responses',
    },
    request: {
      url: 'https://provon.test/gateway/v1/responses',
      body: {
        model: 'cohere/command-r-plus',
        instructions: 'Use short answers.',
        input: 'Hello',
      },
    },
    expectedPrepared: {
      url: 'https://api.cohere.ai/v1/chat',
      responseShape: 'openai',
      body: {
        model: 'command-r-plus',
        message: 'Hello',
        chat_history: [{ role: 'SYSTEM', message: 'Use short answers.' }],
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        response_id: 'cohere-response',
        text: 'Hi',
        finish_reason: 'COMPLETE',
        meta: { tokens: { input_tokens: 4, output_tokens: 2 } },
      },
    },
  },
  {
    name: 'cohere translates embeddings requests and responses',
    provider: 'cohere',
    endpoint: 'embeddings',
    translated: true,
    attempt: {
      model: 'embed-english-v3.0',
      requestedModel: 'cohere/embed-english-v3.0',
      path: '/embeddings',
    },
    request: {
      url: 'https://provon.test/gateway/v1/embeddings',
      body: {
        model: 'cohere/embed-english-v3.0',
        input: ['hello', 'world'],
        encoding_format: 'float',
        dimensions: 256,
      },
    },
    expectedPrepared: {
      url: 'https://api.cohere.ai/v2/embed',
      responseShape: 'openai',
      body: {
        model: 'embed-english-v3.0',
        texts: ['hello', 'world'],
        input_type: 'search_document',
        embedding_types: ['float'],
        output_dimension: 256,
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        embeddings: {
          float: [
            [0.1, 0.2],
            [0.3, 0.4],
          ],
        },
        meta: { billed_units: { input_tokens: 3 } },
      },
    },
  },
  {
    name: 'cohere translates rerank requests to native rerank',
    provider: 'cohere',
    endpoint: 'rerank',
    translated: true,
    attempt: {
      model: 'rerank-english-v3.0',
      requestedModel: 'cohere/rerank-english-v3.0',
      path: '/rerank',
    },
    request: {
      url: 'https://provon.test/gateway/v1/rerank',
      body: {
        model: 'cohere/rerank-english-v3.0',
        query: 'hello',
        documents: ['hello world', 'goodbye'],
        top_n: 1,
        return_documents: true,
      },
    },
    expectedPrepared: {
      url: 'https://api.cohere.ai/v1/rerank',
      responseShape: 'cohere',
      body: {
        model: 'rerank-english-v3.0',
        query: 'hello',
        documents: ['hello world', 'goodbye'],
        top_n: 1,
        return_documents: true,
      },
    },
    providerResponse: {
      headers: { 'content-type': 'application/json' },
      body: {
        id: 'rerank-1',
        results: [{ index: 0, relevance_score: 0.99, document: { text: 'hello world' } }],
      },
    },
  },
];
