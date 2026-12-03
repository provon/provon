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

/** OpenAI-shaped request and response samples: chat, images, videos and video
 * edits stay OpenAI-compatible in body and URL shape. */
export const openAICompatibleTranslationFixtures: TranslationCase[] = [
  {
    name: 'openai-compatible chat completions preserve the OpenAI-compatible JSON shape',
    provider: 'openai',
    endpoint: 'chat-completions',
    translated: false,
    attempt: {
      model: 'gpt-4o-mini',
      requestedModel: 'openai/gpt-4o-mini',
      path: '/chat/completions',
    },
    request: {
      url: 'https://provon.test/gateway/v1/chat/completions?timeout=1',
      headers: { authorization: 'Bearer provon-key', accept: 'application/json' },
      body: {
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true,
      },
    },
    expectedPrepared: {
      url: 'https://api.openai.com/v1/chat/completions?timeout=1',
      responseShape: 'openai',
      headers: { authorization: 'Bearer sk-test', accept: 'application/json' },
      body: {
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true,
      },
    },
  },
  {
    name: 'openai-compatible image generations preserve the OpenAI-compatible JSON shape',
    provider: 'openai',
    endpoint: 'image-generations',
    translated: false,
    attempt: {
      model: 'gpt-image-1',
      requestedModel: 'openai/gpt-image-1',
      path: '/images/generations',
    },
    request: {
      url: 'https://provon.test/gateway/v1/images/generations',
      body: {
        model: 'openai/gpt-image-1',
        prompt: 'A minimal analytics card',
        size: '1024x1024',
        quality: 'high',
      },
    },
    expectedPrepared: {
      url: 'https://api.openai.com/v1/images/generations',
      responseShape: 'openai',
      body: {
        model: 'gpt-image-1',
        prompt: 'A minimal analytics card',
        size: '1024x1024',
        quality: 'high',
      },
    },
  },
  {
    name: 'openai-compatible image variations preserve the OpenAI-compatible JSON shape',
    provider: 'openai',
    endpoint: 'image-variations',
    translated: false,
    attempt: {
      model: 'gpt-image-1',
      requestedModel: 'openai/gpt-image-1',
      path: '/images/variations',
    },
    request: {
      url: 'https://provon.test/gateway/v1/images/variations',
      body: {
        model: 'openai/gpt-image-1',
        image: '<image-file>',
        size: '1024x1024',
        n: 1,
      },
    },
    expectedPrepared: {
      url: 'https://api.openai.com/v1/images/variations',
      responseShape: 'openai',
      body: {
        model: 'gpt-image-1',
        image: '<image-file>',
        size: '1024x1024',
        n: 1,
      },
    },
  },
  {
    name: 'openai-compatible videos create requests preserve the OpenAI-compatible JSON shape',
    provider: 'openai',
    endpoint: 'videos',
    translated: false,
    attempt: {
      model: 'sora-2',
      requestedModel: 'openai/sora-2',
      path: '/videos',
    },
    request: {
      url: 'https://provon.test/gateway/v1/videos',
      body: {
        model: 'openai/sora-2',
        prompt: 'A product walkthrough in a quiet studio',
        size: '1280x720',
        seconds: '4',
      },
    },
    expectedPrepared: {
      url: 'https://api.openai.com/v1/videos',
      responseShape: 'openai',
      body: {
        model: 'sora-2',
        prompt: 'A product walkthrough in a quiet studio',
        size: '1280x720',
        seconds: '4',
      },
    },
  },
  {
    name: 'openai-compatible video extension requests preserve the OpenAI-compatible JSON shape',
    provider: 'openai',
    endpoint: 'video-extensions',
    translated: false,
    attempt: {
      model: 'sora-2',
      requestedModel: 'openai/sora-2',
      path: '/videos/extensions',
    },
    request: {
      url: 'https://provon.test/gateway/v1/videos/extensions',
      body: {
        model: 'openai/sora-2',
        video: 'video_123',
        prompt: 'Continue with a slow camera push.',
      },
    },
    expectedPrepared: {
      url: 'https://api.openai.com/v1/videos/extensions',
      responseShape: 'openai',
      body: {
        model: 'sora-2',
        video: 'video_123',
        prompt: 'Continue with a slow camera push.',
      },
    },
  },
  {
    name: 'openai-compatible video edit requests preserve the OpenAI-compatible JSON shape',
    provider: 'openai',
    endpoint: 'video-edits',
    translated: false,
    attempt: {
      model: 'sora-2',
      requestedModel: 'openai/sora-2',
      path: '/videos/edits',
    },
    request: {
      url: 'https://provon.test/gateway/v1/videos/edits',
      body: {
        model: 'openai/sora-2',
        video: 'video_123',
        prompt: 'Make the lighting brighter.',
      },
    },
    expectedPrepared: {
      url: 'https://api.openai.com/v1/videos/edits',
      responseShape: 'openai',
      body: {
        model: 'sora-2',
        video: 'video_123',
        prompt: 'Make the lighting brighter.',
      },
    },
  },
];
