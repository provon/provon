import { describe, expect, it } from 'vitest';
import type { GatewayAttempt } from '../attempt/types.js';
import { providerTranslationForAttempt } from './translator.js';

describe('Gateway provider translation', () => {
  it('rejects providers without a registered driver', () => {
    const custom = attempt({
      provider: 'custom-provider',
      upstream: {
        authType: 'byok',
        provider: 'custom-provider',
        apiKey: 'sk-test',
        baseUrl: 'https://primary.provider.test/v1',
      },
    });

    expect(() => providerTranslationForAttempt(custom)).toThrow(
      'Gateway provider "custom-provider" is not registered',
    );
  });

  it('uses an exact endpoint URL for a project-defined provider', () => {
    const customAttempt = attempt({
      provider: 'internal-kimi',
      model: 'kimi-2.7-code',
      upstream: {
        provider: 'internal-kimi',
        driverId: 'openai-compatible',
        apiKey: 'custom-secret',
        authType: 'byok',
        endpointConfig: {
          mode: 'exact-url',
          endpointUrls: {
            'chat-completions': 'https://models.example/custom/chat',
          },
        },
        authScheme: { kind: 'header', name: 'x-api-key' },
      },
    });

    const prepared = providerTranslationForAttempt(customAttempt).prepare({
      attempt: customAttempt,
      requestUrl: 'https://provon.test/gateway/v1/chat/completions?trace=1',
      incomingHeaders: new Headers({ authorization: 'Bearer provon-key' }),
      bodyText: JSON.stringify({
        model: 'internal-kimi/kimi-2.7-code',
        messages: [],
      }),
    });

    expect(prepared.url).toBe('https://models.example/custom/chat?trace=1');
    expect(prepared.headers.get('x-api-key')).toBe('custom-secret');
    expect(prepared.headers.has('authorization')).toBe(false);
    expect(JSON.parse(prepared.bodyText)).toMatchObject({ model: 'kimi-2.7-code' });
  });

  it('does not forward caller cookies to upstream providers', () => {
    const openAiAttempt = attempt({
      provider: 'openai',
      model: 'gpt-4o-mini',
      requestedModel: 'openai/gpt-4o-mini',
    });
    const prepared = providerTranslationForAttempt(openAiAttempt).prepare({
      attempt: openAiAttempt,
      requestUrl: 'https://provon.test/gateway/v1/chat/completions',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        cookie: 'authjs.session-token=secret; sidebar_state=true',
        accept: 'application/json',
        'x-provon-request-id': 'gwreq_1',
        'x-otel-conversation-id': 'conversation_1',
      }),
      bodyText: JSON.stringify({ model: 'openai/gpt-4o-mini', messages: [] }),
    });

    expect(prepared.headers.get('cookie')).toBeNull();
    expect(prepared.headers.get('x-provon-request-id')).toBeNull();
    expect(prepared.headers.get('x-otel-conversation-id')).toBeNull();
    expect(prepared.headers.get('accept')).toBe('application/json');
  });
});

type AttemptOverrides = Partial<GatewayAttempt> & { model?: string | null };

function attempt(overrides: AttemptOverrides): GatewayAttempt {
  const upstreamModel = overrides.upstreamModel ?? overrides.model ?? 'gpt-4o';
  const gatewayModel = overrides.gatewayModel ?? overrides.model ?? upstreamModel;
  const { model: _model, ...rest } = overrides;
  return {
    index: 0,
    source: overrides.provider ?? 'openai',
    authType: 'byok',
    provider: overrides.provider ?? 'openai',
    upstream: {
      provider: overrides.provider ?? 'openai',
      apiKey: 'sk-test',
      authType: 'byok',
    },
    requestedModel: overrides.requestedModel ?? gatewayModel,
    gatewayModel,
    upstreamModel,
    path: overrides.path ?? '/chat/completions',
    priority: 10,
    circuitKey: 'byok:openai',
    ...rest,
  };
}
