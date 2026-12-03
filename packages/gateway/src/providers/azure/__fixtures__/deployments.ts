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

/** Azure fixtures: chat completions addressed through the deployment path. */
export const azureTranslationFixtures: TranslationCase[] = [
  {
    name: 'azure translates model to deployment path',
    provider: 'azure',
    endpoint: 'chat-completions',
    translated: false,
    attempt: {
      model: 'gpt-4o-mini-prod',
      requestedModel: 'azure/gpt-4o-mini-prod',
      path: '/chat/completions',
      upstream: {
        provider: 'azure',
        apiKey: 'azure-key',
        authType: 'byok',
        baseUrl: 'https://provon-openai.openai.azure.com',
        headers: { 'api-version': '2025-01-01-preview' },
      },
    },
    request: {
      url: 'https://provon.test/gateway/v1/chat/completions?trace=1',
      body: {
        model: 'azure/gpt-4o-mini-prod',
        messages: [{ role: 'user', content: 'Hello' }],
      },
    },
    expectedPrepared: {
      url: 'https://provon-openai.openai.azure.com/openai/deployments/gpt-4o-mini-prod/chat/completions?api-version=2025-01-01-preview&trace=1',
      responseShape: 'openai',
      headers: { 'api-key': 'azure-key' },
    },
  },
];
