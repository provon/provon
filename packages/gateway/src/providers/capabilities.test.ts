import { describe, expect, it } from 'vitest';
import {
  buildGatewayCapabilityMatrix,
  gatewayProviderSupportsRequirements,
  gatewayRequestCapabilityRequirements,
} from './capabilities.js';
import { gatewayEndpointForPath, gatewayOperationNameForPath } from './endpoints.js';
import type { GatewayProviderKeyWithCredentials } from './keys.js';
import { defaultGatewayProviderRegistry } from './registry.js';

describe('Gateway provider capability matrix', () => {
  it('marks translated and bridged provider endpoint capabilities', () => {
    const matrix = buildGatewayCapabilityMatrix({ nowMs: 123 });
    const anthropic = matrix.providers.find((provider) => provider.provider === 'anthropic');
    const responses = anthropic?.endpoints.find((endpoint) => endpoint.endpoint === 'responses');

    expect(matrix.generatedAt).toBe(123);
    expect(responses).toMatchObject({
      status: 'bridged',
      translated: true,
      bridgesTo: 'messages',
      nativeEndpoint: '/messages',
    });
  });

  it('infers endpoint and feature requirements from OpenAI-shaped requests', () => {
    const requirements = gatewayRequestCapabilityRequirements({
      path: '/v1/chat/completions',
      requestBodyText: JSON.stringify({
        model: 'gpt-4o',
        stream: true,
        response_format: { type: 'json_schema', json_schema: { schema: { type: 'object' } } },
        tools: [{ type: 'function', function: { name: 'lookup' } }],
        messages: [
          {
            role: 'user',
            content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }],
          },
        ],
      }),
    });

    expect(requirements.endpoint).toBe('chat-completions');
    expect(requirements.model).toBe('gpt-4o');
    expect(requirements.features).toEqual(
      expect.arrayContaining(['streaming', 'tool-calling', 'structured-outputs', 'vision-input']),
    );
  });

  it('does not demand the reasoning capability when reasoning is explicitly disabled', () => {
    const disabledThinking = gatewayRequestCapabilityRequirements({
      path: '/v1/chat/completions',
      requestBodyText: JSON.stringify({
        model: 'provon/deepseek-flash',
        thinking: { type: 'disabled' },
        messages: [{ role: 'user', content: 'ok' }],
      }),
    });
    const disabledEffort = gatewayRequestCapabilityRequirements({
      path: '/v1/chat/completions',
      requestBodyText: JSON.stringify({
        model: 'provon/deepseek-flash',
        reasoning_effort: 'off',
        messages: [{ role: 'user', content: 'ok' }],
      }),
    });

    expect(disabledThinking.features).not.toContain('reasoning');
    expect(disabledEffort.features).not.toContain('reasoning');
  });

  it('demands the reasoning capability only for an enabled reasoning directive', () => {
    const enabledThinking = gatewayRequestCapabilityRequirements({
      path: '/v1/chat/completions',
      requestBodyText: JSON.stringify({
        model: 'provon/deepseek-flash',
        thinking: { type: 'enabled' },
        messages: [{ role: 'user', content: 'ok' }],
      }),
    });
    const lowEffort = gatewayRequestCapabilityRequirements({
      path: '/v1/chat/completions',
      requestBodyText: JSON.stringify({
        model: 'provon/deepseek-flash',
        reasoning_effort: 'low',
        messages: [{ role: 'user', content: 'ok' }],
      }),
    });
    const absent = gatewayRequestCapabilityRequirements({
      path: '/v1/chat/completions',
      requestBodyText: JSON.stringify({
        model: 'provon/deepseek-flash',
        messages: [{ role: 'user', content: 'ok' }],
      }),
    });

    expect(enabledThinking.features).toContain('reasoning');
    expect(lowEffort.features).toContain('reasoning');
    expect(absent.features).not.toContain('reasoning');
  });

  it('filters providers by endpoint and feature support', () => {
    const anthropic = defaultGatewayProviderRegistry.manifest('anthropic');
    const cohere = defaultGatewayProviderRegistry.manifest('cohere');
    expect(anthropic).not.toBeNull();
    expect(cohere).not.toBeNull();

    const requirements = {
      endpoint: 'responses' as const,
      model: 'claude-3-5-sonnet-latest',
      features: ['vision-input' as const],
    };

    expect(gatewayProviderSupportsRequirements(anthropic!, requirements)).toBe(true);
    expect(gatewayProviderSupportsRequirements(cohere!, requirements)).toBe(false);
  });

  it('reports a configured Responses compatibility layer as bridged', () => {
    const key: GatewayProviderKeyWithCredentials = {
      id: 'key_custom',
      organizationId: 'org_1',
      projectId: 'project_1',
      provider: 'internal-kimi',
      driverId: 'openai-compatible',
      providerKind: 'custom',
      displayName: 'Internal Kimi',
      enabled: true,
      endpointConfig: {
        mode: 'exact-url',
        endpointUrls: {
          'chat-completions': 'https://models.example/custom/chat',
        },
        endpointBridges: {
          responses: 'chat-completions',
        },
      },
      authScheme: { kind: 'bearer' },
      baseUrl: null,
      authType: 'byok',
      priority: 0,
      timeoutMs: null,
      fallbackPolicy: null,
      retryPolicy: null,
      circuitBreakerPolicy: null,
      headerOverrides: {},
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
      credentials: [],
      modelBindings: [
        {
          id: 'binding_1',
          organizationId: 'org_1',
          projectId: 'project_1',
          keyId: 'key_custom',
          gatewayModelId: 'kimi-2.7-code',
          normalizedGatewayModelId: 'kimi-2.7-code',
          upstreamModelId: 'kimi-2.7-code',
          normalizedUpstreamModelId: 'kimi-2.7-code',
          endpointTypes: ['chat-completions'],
          features: ['streaming'],
          metadata: {},
          source: 'manual',
          enabled: true,
          contextWindow: null,
          maxOutputTokens: null,
          pricingProfileId: null,
          lastSyncedAt: null,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    };
    const matrix = buildGatewayCapabilityMatrix({ keys: [key], nowMs: 123 });
    const responses = matrix.keys[0]?.endpoints.find(
      (endpoint) => endpoint.endpoint === 'responses',
    );

    expect(responses).toMatchObject({
      status: 'bridged',
      bridgesTo: 'chat-completions',
      modelBindingCount: 1,
    });
  });

  it('recognizes OpenAI image and video generation endpoint families', () => {
    const openai = defaultGatewayProviderRegistry.manifest('openai');
    const groq = defaultGatewayProviderRegistry.manifest('groq');
    expect(openai).not.toBeNull();
    expect(groq).not.toBeNull();

    expect(gatewayEndpointForPath('/v1/images/generations')).toBe('image-generations');
    expect(gatewayEndpointForPath('/v1/images/edits')).toBe('image-edits');
    expect(gatewayEndpointForPath('/v1/images/variations')).toBe('image-variations');
    expect(gatewayOperationNameForPath('/v1/images/variations')).toBe('image');
    expect(gatewayEndpointForPath('/v1/videos/extensions')).toBe('video-extensions');
    expect(gatewayEndpointForPath('/v1/videos/edits')).toBe('video-edits');
    expect(gatewayEndpointForPath('/v1/videos/video_123/content')).toBe('videos');
    expect(gatewayOperationNameForPath('/v1/videos/video_123/content')).toBe('video');

    const imageRequirements = gatewayRequestCapabilityRequirements({
      path: '/v1/images/generations',
      requestBodyText: JSON.stringify({ model: 'gpt-image-1', prompt: 'A clean product mockup' }),
    });
    const videoRequirements = gatewayRequestCapabilityRequirements({
      path: '/v1/videos/video_123/content',
      requestBodyText: '',
    });
    const videoEditRequirements = gatewayRequestCapabilityRequirements({
      path: '/v1/videos/edits',
      requestBodyText: JSON.stringify({ model: 'sora-2', prompt: 'Make it brighter' }),
    });

    expect(gatewayProviderSupportsRequirements(openai!, imageRequirements)).toBe(true);
    expect(gatewayProviderSupportsRequirements(openai!, videoRequirements)).toBe(true);
    expect(gatewayProviderSupportsRequirements(openai!, videoEditRequirements)).toBe(true);
    expect(gatewayProviderSupportsRequirements(groq!, videoRequirements)).toBe(false);
    expect(gatewayProviderSupportsRequirements(groq!, videoEditRequirements)).toBe(false);
  });
});
