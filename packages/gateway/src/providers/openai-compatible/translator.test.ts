import { describe, expect, it } from 'vitest';
import type { GatewayAttempt } from '../../attempt/types.js';
import { defaultGatewayProviderRegistry } from '../registry.js';
import { providerTranslationForAttempt } from '../translator.js';
import { sseData } from '../../http/streams.js';
import { openAICompatibleTranslationFixtures } from './__fixtures__/chat-media.js';
import type { TranslationCase } from './__fixtures__/chat-media.js';

type FixtureJsonObject = Record<string, unknown>;
type FixtureAttemptOverrides = Partial<GatewayAttempt> & { model?: string | null };

function buildFixtureAttempt(provider: string, overrides: FixtureAttemptOverrides): GatewayAttempt {
  const upstreamModel = overrides.upstreamModel ?? overrides.model ?? 'gpt-4o-mini';
  const gatewayModel = overrides.gatewayModel ?? overrides.model ?? upstreamModel;
  const { model: _model, ...rest } = overrides;
  return {
    index: 0,
    source: provider,
    authType: 'byok',
    provider,
    upstream: { provider, apiKey: 'sk-test', authType: 'byok' },
    requestedModel: overrides.requestedModel ?? gatewayModel,
    gatewayModel,
    upstreamModel,
    path: overrides.path ?? '/chat/completions',
    priority: 10,
    circuitKey: `byok:${provider}`,
    ...rest,
  };
}

function parseFixtureJsonObject(input: string): FixtureJsonObject {
  const parsed: unknown = JSON.parse(input);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as FixtureJsonObject)
    : {};
}

function parseFixtureSseEvents(input: string): Array<FixtureJsonObject | '[DONE]'> {
  return input
    .split(/\r?\n\r?\n/)
    .map((block) => sseData(block))
    .filter(Boolean)
    .map((data) => (data === '[DONE]' ? '[DONE]' : parseFixtureJsonObject(data)));
}

function fixtureProviderResponse(
  input: NonNullable<TranslationCase['providerResponse']>,
): Response {
  return new Response(typeof input.body === 'string' ? input.body : JSON.stringify(input.body), {
    status: input.status ?? 200,
    headers: input.headers,
  });
}

function runTranslationFixtures(provider: string, fixtures: readonly TranslationCase[]): void {
  describe(`${provider} translation`, () => {
    it.each(fixtures)('$name', async (fixture) => {
      const manifest = defaultGatewayProviderRegistry.manifest(fixture.provider);
      expect(manifest, fixture.provider).not.toBeNull();
      expect(
        manifest?.capabilities.endpoints.some((entry) => entry.endpoint === fixture.endpoint),
      ).toBe(true);
      expect(
        manifest?.capabilities.endpoints.find((entry) => entry.endpoint === fixture.endpoint)
          ?.translated,
      ).toBe(fixture.translated);

      const attempt = buildFixtureAttempt(fixture.provider, fixture.attempt);
      const translation = providerTranslationForAttempt(attempt);
      const prepared = translation.prepare({
        attempt,
        requestUrl: fixture.request.url ?? `https://provon.test/gateway/v1${attempt.path}`,
        incomingHeaders: new Headers(fixture.request.headers ?? { authorization: 'Bearer provon' }),
        bodyText: JSON.stringify(fixture.request.body),
      });

      expect(prepared.url).toBe(fixture.expectedPrepared.url);
      expect(prepared.responseShape).toBe(
        fixture.expectedPrepared.responseShape ?? attempt.provider,
      );
      for (const [name, value] of Object.entries(fixture.expectedPrepared.headers ?? {})) {
        expect(prepared.headers.get(name)).toBe(value);
      }
      const preparedBody = parseFixtureJsonObject(prepared.bodyText);
      if (fixture.expectedPrepared.body)
        expect(preparedBody).toEqual(fixture.expectedPrepared.body);
      preparedBodyChecks[fixture.name]?.(preparedBody);

      if (!fixture.providerResponse) return;
      const mapped = await translation.mapResponse(
        fixtureProviderResponse(fixture.providerResponse),
        attempt,
      );
      if (streamChecks[fixture.name]) {
        streamChecks[fixture.name]!(parseFixtureSseEvents(await mapped.text()));
        return;
      }
      mappedBodyChecks[fixture.name]?.(parseFixtureJsonObject(await mapped.text()));
    });
  });
}

const preparedBodyChecks: Record<string, (body: FixtureJsonObject) => void> = {};
const mappedBodyChecks: Record<string, (body: FixtureJsonObject) => void> = {};
const streamChecks: Record<string, (events: Array<FixtureJsonObject | '[DONE]'>) => void> = {};

runTranslationFixtures('openai', openAICompatibleTranslationFixtures);

describe('OpenAI-compatible translator', () => {
  it('prepares OpenAI-compatible requests by replacing provider-qualified models', () => {
    const prepared = providerTranslationForAttempt(
      attempt({
        provider: 'openai',
        model: 'gpt-4o-mini',
        requestedModel: 'openai/gpt-4o-mini',
      }),
    ).prepare({
      attempt: attempt({
        provider: 'openai',
        model: 'gpt-4o-mini',
        requestedModel: 'openai/gpt-4o-mini',
      }),
      requestUrl: 'https://provon.test/gateway/v1/chat/completions?timeout=1',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        accept: 'application/json',
      }),
      bodyText: JSON.stringify({ model: 'openai/gpt-4o-mini', messages: [] }),
    });

    expect(prepared.url).toBe('https://api.openai.com/v1/chat/completions?timeout=1');
    expect(prepared.headers.get('authorization')).toBe('Bearer sk-test');
    expect(JSON.parse(prepared.bodyText)).toMatchObject({ model: 'gpt-4o-mini' });
  });

  it('bridges OpenAI Responses through a custom Chat Completions endpoint', async () => {
    const customAttempt = attempt({
      provider: 'internal-kimi',
      model: 'kimi-2.7-code',
      requestedModel: 'internal-kimi/kimi-2.7-code',
      path: '/responses',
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
          endpointBridges: {
            responses: 'chat-completions',
          },
        },
      },
    });
    const adapter = providerTranslationForAttempt(customAttempt);
    const prepared = adapter.prepare({
      attempt: customAttempt,
      requestUrl: 'https://provon.test/gateway/v1/responses',
      incomingHeaders: new Headers({ 'content-type': 'application/json' }),
      bodyText: JSON.stringify({
        model: 'internal-kimi/kimi-2.7-code',
        instructions: 'Be concise.',
        input: 'Hello',
        max_output_tokens: 32,
        tools: [
          {
            type: 'function',
            name: 'lookup',
            description: 'Look up a value',
            parameters: { type: 'object' },
            strict: true,
          },
        ],
        text: {
          format: {
            type: 'json_schema',
            name: 'answer',
            schema: { type: 'object' },
            strict: true,
          },
        },
      }),
    });

    expect(prepared.url).toBe('https://models.example/custom/chat');
    expect(prepared.responseShape).toBe('openai');
    expect(JSON.parse(prepared.bodyText)).toMatchObject({
      model: 'kimi-2.7-code',
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Hello' },
      ],
      max_tokens: 32,
      tools: [
        {
          type: 'function',
          function: {
            name: 'lookup',
            description: 'Look up a value',
            parameters: { type: 'object' },
            strict: true,
          },
        },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'answer',
          schema: { type: 'object' },
          strict: true,
        },
      },
    });

    const mapped = await adapter.mapResponse(
      Response.json({
        id: 'chatcmpl_bridge',
        model: 'kimi-2.7-code',
        choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      }),
      customAttempt,
    );
    await expect(mapped.json()).resolves.toMatchObject({
      id: 'chatcmpl_bridge',
      object: 'response',
      status: 'completed',
      output_text: 'Hi',
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    });
  });

  it('prepares NVIDIA NIM requests with the OpenAI-compatible JSON body shape', () => {
    const nvidiaAttempt = attempt({
      provider: 'nvidia',
      model: 'nvidia/llama-3.1-nemotron-70b-instruct',
      requestedModel: 'nvidia/nvidia/llama-3.1-nemotron-70b-instruct',
    });
    const prepared = providerTranslationForAttempt(nvidiaAttempt).prepare({
      attempt: nvidiaAttempt,
      requestUrl: 'https://provon.test/gateway/v1/chat/completions?timeout=1',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        accept: 'application/json',
      }),
      bodyText: JSON.stringify({
        model: 'nvidia/nvidia/llama-3.1-nemotron-70b-instruct',
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    });

    expect(prepared.url).toBe('https://integrate.api.nvidia.com/v1/chat/completions?timeout=1');
    expect(prepared.headers.get('authorization')).toBe('Bearer sk-test');
    expect(prepared.headers.get('accept')).toBe('application/json');
    expect(JSON.parse(prepared.bodyText)).toMatchObject({
      model: 'nvidia/llama-3.1-nemotron-70b-instruct',
      messages: [{ role: 'user', content: 'Hello' }],
    });
  });

  it('identifies Provon on OpenRouter upstream requests', () => {
    const openRouterAttempt = attempt({
      provider: 'openrouter',
      model: 'openai/gpt-5-mini',
      requestedModel: 'openrouter/openai/gpt-5-mini',
    });
    const prepared = providerTranslationForAttempt(openRouterAttempt).prepare({
      attempt: openRouterAttempt,
      requestUrl: 'https://provon.test/gateway/v1/chat/completions',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        accept: 'application/json',
      }),
      bodyText: JSON.stringify({
        model: 'openrouter/openai/gpt-5-mini',
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    });

    expect(prepared.headers.get('HTTP-Referer')).toBe('https://provon.dev');
    expect(prepared.headers.get('X-OpenRouter-Title')).toBe('Provon');
  });

  it('allows OpenRouter target header overrides to replace Provon defaults', () => {
    const openRouterAttempt = attempt({
      provider: 'openrouter',
      model: 'openai/gpt-5-mini',
      requestedModel: 'openrouter/openai/gpt-5-mini',
      upstream: {
        authType: 'byok',
        provider: 'openrouter',
        apiKey: 'sk-test',
        headers: {
          'HTTP-Referer': 'https://customer.example',
          'X-OpenRouter-Title': 'Customer App',
        },
      },
    });
    const prepared = providerTranslationForAttempt(openRouterAttempt).prepare({
      attempt: openRouterAttempt,
      requestUrl: 'https://provon.test/gateway/v1/chat/completions',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        accept: 'application/json',
      }),
      bodyText: JSON.stringify({
        model: 'openrouter/openai/gpt-5-mini',
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    });

    expect(prepared.headers.get('HTTP-Referer')).toBe('https://customer.example');
    expect(prepared.headers.get('X-OpenRouter-Title')).toBe('Customer App');
  });

  it('passes OpenAI video subpaths through to the upstream API', () => {
    const openAiAttempt = attempt({
      provider: 'openai',
      model: null,
      requestedModel: '',
      path: '/videos/video_123/content',
    });
    const prepared = providerTranslationForAttempt(openAiAttempt).prepare({
      attempt: openAiAttempt,
      requestUrl: 'https://provon.test/gateway/v1/videos/video_123/content?variant=thumbnail',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        accept: 'video/mp4',
      }),
      bodyText: '',
    });

    expect(prepared.url).toBe(
      'https://api.openai.com/v1/videos/video_123/content?variant=thumbnail',
    );
    expect(prepared.headers.get('authorization')).toBe('Bearer sk-test');
    expect(prepared.headers.get('accept')).toBe('video/mp4');
    expect(prepared.bodyText).toBe('');
  });

  it('passes OpenAI video edit and extension endpoints through to the upstream API', () => {
    const extensionAttempt = attempt({
      provider: 'openai',
      model: 'sora-2',
      requestedModel: 'openai/sora-2',
      path: '/videos/extensions',
    });
    const extension = providerTranslationForAttempt(extensionAttempt).prepare({
      attempt: extensionAttempt,
      requestUrl: 'https://provon.test/gateway/v1/videos/extensions',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        'content-type': 'application/json',
      }),
      bodyText: JSON.stringify({ model: 'openai/sora-2', video: 'video_123' }),
    });
    expect(extension.url).toBe('https://api.openai.com/v1/videos/extensions');
    expect(JSON.parse(extension.bodyText)).toMatchObject({ model: 'sora-2' });

    const editAttempt = attempt({
      provider: 'openai',
      model: 'sora-2',
      requestedModel: 'openai/sora-2',
      path: '/videos/edits',
    });
    const edit = providerTranslationForAttempt(editAttempt).prepare({
      attempt: editAttempt,
      requestUrl: 'https://provon.test/gateway/v1/videos/edits',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        'content-type': 'application/json',
      }),
      bodyText: JSON.stringify({ model: 'openai/sora-2', video: 'video_123' }),
    });
    expect(edit.url).toBe('https://api.openai.com/v1/videos/edits');
    expect(JSON.parse(edit.bodyText)).toMatchObject({ model: 'sora-2' });
  });

  it('preserves multipart video edit bytes while replacing provider-qualified models', () => {
    const openAiAttempt = attempt({
      provider: 'openai',
      model: 'sora-2',
      requestedModel: 'openai/sora-2',
      path: '/videos/edits',
    });
    const bodyText = [
      '--provon',
      'Content-Disposition: form-data; name="model"',
      '',
      'openai/sora-2',
      '--provon',
      'Content-Disposition: form-data; name="video"; filename="video.bin"',
      'Content-Type: application/octet-stream',
      '',
      'raw-\u0000-video',
      '--provon--',
      '',
    ].join('\r\n');
    const bodyBytes = new TextEncoder().encode(bodyText);
    const prepared = providerTranslationForAttempt(openAiAttempt).prepare({
      attempt: openAiAttempt,
      requestUrl: 'https://provon.test/gateway/v1/videos/edits',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        'content-type': 'multipart/form-data; boundary=provon',
      }),
      bodyText,
      bodyBytes,
    });

    expect(prepared.url).toBe('https://api.openai.com/v1/videos/edits');
    expect(prepared.body).toBeInstanceOf(ArrayBuffer);
    const forwarded = new TextDecoder().decode(prepared.body as ArrayBuffer);
    expect(forwarded).toContain('\r\n\r\nsora-2\r\n--provon');
    expect(forwarded).toContain('raw-\u0000-video');
  });

  it('preserves multipart image edit bytes while replacing provider-qualified models', async () => {
    const openAiAttempt = attempt({
      provider: 'openai',
      model: 'gpt-image-1',
      requestedModel: 'openai/gpt-image-1',
      path: '/images/edits',
    });
    const bodyText = [
      '--provon',
      'Content-Disposition: form-data; name="model"',
      '',
      'openai/gpt-image-1',
      '--provon',
      'Content-Disposition: form-data; name="image"; filename="image.bin"',
      'Content-Type: application/octet-stream',
      '',
      'raw-\u0000-image',
      '--provon--',
      '',
    ].join('\r\n');
    const bodyBytes = new TextEncoder().encode(bodyText);
    const prepared = providerTranslationForAttempt(openAiAttempt).prepare({
      attempt: openAiAttempt,
      requestUrl: 'https://provon.test/gateway/v1/images/edits',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        'content-type': 'multipart/form-data; boundary=provon',
      }),
      bodyText,
      bodyBytes,
    });

    expect(prepared.url).toBe('https://api.openai.com/v1/images/edits');
    expect(prepared.body).toBeInstanceOf(ArrayBuffer);
    const forwarded = new TextDecoder().decode(prepared.body as ArrayBuffer);
    expect(forwarded).toContain('\r\n\r\ngpt-image-1\r\n--provon');
    expect(forwarded).toContain('raw-\u0000-image');
  });

  it('normalizes OpenAI Realtime client secret requests without legacy sessions', () => {
    const realtimeAttempt = attempt({
      provider: 'openai',
      model: 'gpt-realtime',
      requestedModel: 'openai/gpt-realtime',
      path: '/realtime/client_secrets',
    });
    const prepared = providerTranslationForAttempt(realtimeAttempt).prepare({
      attempt: realtimeAttempt,
      requestUrl: 'https://provon.test/gateway/v1/realtime/client_secrets',
      incomingHeaders: new Headers({ authorization: 'Bearer provon-key' }),
      bodyText: JSON.stringify({
        model: 'openai/gpt-realtime',
        session: {
          model: 'openai/gpt-realtime',
          input_audio_transcription: { model: 'openai/gpt-4o-mini-transcribe' },
        },
      }),
    });

    expect(prepared.url).toBe('https://api.openai.com/v1/realtime/client_secrets');
    expect(prepared.headers.get('authorization')).toBe('Bearer sk-test');
    const body = JSON.parse(prepared.bodyText);
    expect(body).not.toHaveProperty('model');
    expect(body.session).toMatchObject({
      type: 'realtime',
      model: 'gpt-realtime',
      input_audio_transcription: { model: 'gpt-4o-mini-transcribe' },
    });
  });

  it('normalizes Realtime calls query models for OpenAI-compatible upstreams', () => {
    const realtimeAttempt = attempt({
      provider: 'openai',
      model: 'gpt-realtime',
      requestedModel: 'openai/gpt-realtime',
      path: '/realtime/calls',
    });
    const prepared = providerTranslationForAttempt(realtimeAttempt).prepare({
      attempt: realtimeAttempt,
      requestUrl:
        'https://provon.test/gateway/v1/realtime/calls?model=openai/gpt-realtime&intent=voice',
      incomingHeaders: new Headers({
        authorization: 'Bearer provon-key',
        'content-type': 'application/sdp',
      }),
      bodyText: 'v=0',
    });

    expect(prepared.url).toBe(
      'https://api.openai.com/v1/realtime/calls?model=gpt-realtime&intent=voice',
    );
    expect(prepared.bodyText).toBe('v=0');
  });

  it('maps bridged Chat Completions streams to Responses SSE events', async () => {
    const customAttempt = attempt({
      provider: 'internal-kimi',
      model: 'kimi-2.7-code',
      path: '/responses',
      upstream: {
        provider: 'internal-kimi',
        driverId: 'openai-compatible',
        apiKey: 'custom-secret',
        authType: 'byok',
        endpointConfig: {
          mode: 'base-url',
          baseUrl: 'https://models.example/v1',
          enabledEndpoints: ['chat-completions'],
          endpointBridges: { responses: 'chat-completions' },
        },
      },
    });
    const adapter = providerTranslationForAttempt(customAttempt);
    const source = [
      {
        id: 'chatcmpl_bridge',
        object: 'chat.completion.chunk',
        created: 123,
        model: 'kimi-2.7-code',
        choices: [{ index: 0, delta: { role: 'assistant', content: 'Hel' } }],
      },
      {
        id: 'chatcmpl_bridge',
        object: 'chat.completion.chunk',
        created: 123,
        model: 'kimi-2.7-code',
        choices: [{ index: 0, delta: { content: 'lo' }, finish_reason: 'stop' }],
      },
      {
        id: 'chatcmpl_bridge',
        object: 'chat.completion.chunk',
        created: 123,
        model: 'kimi-2.7-code',
        choices: [],
        usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
      },
    ]
      .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
      .join('')
      .concat('data: [DONE]\n\n');
    const mapped = await adapter.mapResponse(
      new Response(source, { headers: { 'content-type': 'text/event-stream' } }),
      customAttempt,
    );
    const text = await mapped.text();

    expect(text).toContain('event: response.created');
    expect(text).toContain('"type":"response.output_text.delta"');
    expect(text).toContain('"delta":"Hel"');
    expect(text).toContain('"delta":"lo"');
    expect(text).toContain('"type":"response.output_text.done"');
    expect(text).toContain('"type":"response.completed"');
    expect(text).toContain('"output_text":"Hello"');
    expect(text).toContain('"usage":{"input_tokens":3,"output_tokens":1,"total_tokens":4}');
    expect(text).not.toContain('chat.completion.chunk');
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
