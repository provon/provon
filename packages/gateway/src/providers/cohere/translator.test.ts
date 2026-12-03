import { describe, expect, it } from 'vitest';
import type { GatewayAttempt } from '../../attempt/types.js';
import { defaultGatewayProviderRegistry } from '../registry.js';
import { providerTranslationForAttempt } from '../translator.js';
import { sseData } from '../../http/streams.js';
import { cohereTranslationFixtures } from './__fixtures__/chat-embeddings-rerank.js';
import type { TranslationCase } from './__fixtures__/chat-embeddings-rerank.js';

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

const mappedBodyChecks: Record<string, (body: FixtureJsonObject) => void> = {
  'cohere translates chat completions requests and responses': (body) => {
    expect(body).toMatchObject({
      id: 'cohere-1',
      object: 'chat.completion',
      model: 'command-r-plus',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hi' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    });
  },
  'cohere translates responses API to chat and back': (body) => {
    expect(body).toMatchObject({
      id: 'cohere-response',
      object: 'response',
      output_text: 'Hi',
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    });
  },
  'cohere translates embeddings requests and responses': (body) => {
    expect(body).toEqual({
      object: 'list',
      model: 'embed-english-v3.0',
      data: [
        { object: 'embedding', index: 0, embedding: [0.1, 0.2] },
        { object: 'embedding', index: 1, embedding: [0.3, 0.4] },
      ],
      usage: { prompt_tokens: 3, total_tokens: 3 },
    });
  },
  'cohere translates rerank requests to native rerank': (body) => {
    expect(body).toEqual({
      id: 'rerank-1',
      results: [{ index: 0, relevance_score: 0.99, document: { text: 'hello world' } }],
    });
  },
};

const streamChecks: Record<string, (events: Array<FixtureJsonObject | '[DONE]'>) => void> = {};

runTranslationFixtures('cohere', cohereTranslationFixtures);

describe('Cohere translator', () => {
  it('maps OpenAI chat completions to Cohere chat requests and responses', async () => {
    const cohereAttempt = attempt({
      provider: 'cohere',
      model: 'command-r-plus',
      requestedModel: 'cohere/command-r-plus',
    });
    const adapter = providerTranslationForAttempt(cohereAttempt);
    const prepared = adapter.prepare({
      attempt: cohereAttempt,
      requestUrl: 'https://provon.test/gateway/v1/chat/completions',
      incomingHeaders: new Headers({ authorization: 'Bearer provon-key' }),
      bodyText: JSON.stringify({
        model: 'cohere/command-r-plus',
        messages: [
          { role: 'system', content: 'Use short answers.' },
          { role: 'user', content: 'Hello' },
        ],
        top_p: 0.8,
      }),
    });

    expect(prepared.url).toBe('https://api.cohere.ai/v1/chat');
    expect(prepared.headers.get('authorization')).toBe('Bearer sk-test');
    expect(JSON.parse(prepared.bodyText)).toMatchObject({
      model: 'command-r-plus',
      message: 'Hello',
      chat_history: [{ role: 'SYSTEM', message: 'Use short answers.' }],
      p: 0.8,
    });

    const mapped = await adapter.mapResponse(
      new Response(
        JSON.stringify({
          response_id: 'cohere-1',
          text: 'Hi',
          finish_reason: 'COMPLETE',
          meta: { tokens: { input_tokens: 4, output_tokens: 2 } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
      cohereAttempt,
    );
    const body = await mapped.json();

    expect(body.id).toBe('cohere-1');
    expect(body.choices[0].message.content).toBe('Hi');
    expect(body.choices[0].finish_reason).toBe('stop');
    expect(body.usage.total_tokens).toBe(6);
  });

  it('maps OpenAI responses requests to Cohere chat requests and responses', async () => {
    const cohereAttempt = attempt({
      provider: 'cohere',
      model: 'command-r-plus',
      requestedModel: 'cohere/command-r-plus',
      path: '/responses',
    });
    const adapter = providerTranslationForAttempt(cohereAttempt);
    const prepared = adapter.prepare({
      attempt: cohereAttempt,
      requestUrl: 'https://provon.test/gateway/v1/responses',
      incomingHeaders: new Headers({ authorization: 'Bearer provon-key' }),
      bodyText: JSON.stringify({
        model: 'cohere/command-r-plus',
        instructions: 'Use short answers.',
        input: 'Hello',
      }),
    });

    expect(prepared.url).toBe('https://api.cohere.ai/v1/chat');
    expect(JSON.parse(prepared.bodyText)).toMatchObject({
      model: 'command-r-plus',
      message: 'Hello',
      chat_history: [{ role: 'SYSTEM', message: 'Use short answers.' }],
    });

    const mapped = await adapter.mapResponse(
      new Response(
        JSON.stringify({
          response_id: 'cohere-1',
          text: 'Hi',
          finish_reason: 'COMPLETE',
          meta: { tokens: { input_tokens: 4, output_tokens: 2 } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
      cohereAttempt,
    );
    const body = await mapped.json();

    expect(body).toMatchObject({
      id: 'cohere-1',
      object: 'response',
      output_text: 'Hi',
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    });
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
