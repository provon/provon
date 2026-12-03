import { describe, expect, it } from 'vitest';
import {
  assertValidEndpointBridges,
  endpointConfigSupportStatus,
  endpointConfigSupports,
  resolveConfiguredEndpointUrl,
} from './endpoint-config.js';

describe('Gateway provider endpoint configuration', () => {
  it('uses exact endpoint URLs without appending the adapter path', () => {
    const config = {
      mode: 'exact-url' as const,
      endpointUrls: {
        'chat-completions': 'https://models.example/custom/chat',
      },
    };

    expect(
      resolveConfiguredEndpointUrl({
        config,
        requestPath: '/chat/completions',
        adapterPath: '/chat/completions',
        requestUrl: 'https://gateway.example/v1/chat/completions?trace=1',
      }),
    ).toBe('https://models.example/custom/chat?trace=1');
    expect(endpointConfigSupports(config, 'embeddings')).toBe(false);
  });

  it('appends the adapter path in base URL mode', () => {
    expect(
      resolveConfiguredEndpointUrl({
        config: {
          mode: 'base-url',
          baseUrl: 'https://models.example/v1',
          enabledEndpoints: ['chat-completions'],
        },
        requestPath: '/chat/completions',
        adapterPath: '/chat/completions',
        requestUrl: 'https://gateway.example/v1/chat/completions',
      }),
    ).toBe('https://models.example/v1/chat/completions');
  });

  it('resolves a bridged Responses request through the native Chat Completions endpoint', () => {
    const config = {
      mode: 'exact-url' as const,
      endpointUrls: {
        'chat-completions': 'https://models.example/custom/chat',
      },
      endpointBridges: {
        responses: 'chat-completions' as const,
      },
    };

    expect(endpointConfigSupportStatus(config, 'responses')).toBe('bridged');
    expect(endpointConfigSupports(config, 'responses')).toBe(true);
    expect(
      resolveConfiguredEndpointUrl({
        config,
        requestPath: '/responses',
        adapterPath: '/chat/completions',
        requestUrl: 'https://gateway.example/v1/responses?trace=1',
      }),
    ).toBe('https://models.example/custom/chat?trace=1');
  });

  it('rejects endpoint bridges without their native target', () => {
    expect(() =>
      assertValidEndpointBridges({
        mode: 'base-url',
        baseUrl: 'https://models.example/v1',
        enabledEndpoints: ['embeddings'],
        endpointBridges: { responses: 'chat-completions' },
      }),
    ).toThrow(/requires native endpoint "chat-completions"/);
  });
});
