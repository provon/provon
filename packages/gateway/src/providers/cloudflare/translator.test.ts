import { describe, expect, it } from 'vitest';
import type { GatewayAttempt } from '../../attempt/types.js';
import { defaultGatewayProviderRegistry } from '../registry.js';
import { providerTranslationForAttempt } from '../translator.js';
import { sseData } from '../../http/streams.js';
import { cloudflareTranslationFixtures } from './__fixtures__/workers-inference.js';
import type { TranslationCase } from './__fixtures__/workers-inference.js';
import { cloudflareTranslator } from './translator.js';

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
  'cloudflare workers ai translates chat completions requests and responses': (body) => {
    expect(body).toMatchObject({
      object: 'chat.completion',
      model: '@cf/meta/llama-3.1-8b-instruct',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hi' },
          finish_reason: 'stop',
        },
      ],
    });
  },
  'cloudflare workers ai translates responses API through chat': (body) => {
    expect(body).toMatchObject({
      object: 'response',
      status: 'completed',
      model: '@cf/meta/llama-3.1-8b-instruct',
      output_text: 'Hi',
    });
  },
  'cloudflare workers ai translates embeddings requests and responses': (body) => {
    expect(body).toEqual({
      object: 'list',
      model: '@cf/baai/bge-base-en-v1.5',
      data: [
        { object: 'embedding', index: 0, embedding: [0.1, 0.2] },
        { object: 'embedding', index: 1, embedding: [0.3, 0.4] },
      ],
      usage: { prompt_tokens: 0, total_tokens: 0 },
    });
  },
  'cloudflare workers ai translates image generation requests and responses': (body) => {
    expect(body.data).toEqual([{ b64_json: 'base64-image' }]);
  },
};

const streamChecks: Record<string, (events: Array<FixtureJsonObject | '[DONE]'>) => void> = {
  'cloudflare workers ai translates response_text stream chunks': (events) => {
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      object: 'chat.completion.chunk',
      model: '@cf/nvidia/nemotron-mini-4b-instruct',
      choices: [{ delta: { role: 'assistant', content: 'Hel' }, finish_reason: null }],
    });
    expect(events[1]).toMatchObject({
      choices: [{ delta: { content: 'lo' }, finish_reason: null }],
    });
    expect(events[2]).toBe('[DONE]');
  },
};

runTranslationFixtures('cloudflare', cloudflareTranslationFixtures);

const attempt = {
  path: '/chat/completions',
  provider: 'cloudflare',
  upstreamModel: '@cf/test',
  upstream: {},
} as GatewayAttempt;

describe('Cloudflare chat supply details', () => {
  it('preserves tools, structured output and generation parameters', () => {
    const body = {
      messages: [],
      tools: [{ type: 'function', function: { name: 'weather' } }],
      tool_choice: 'auto',
      response_format: { type: 'json_object' },
      temperature: 0.3,
    };
    expect(
      JSON.parse(cloudflareTranslator.body({ attempt, bodyText: JSON.stringify(body) })),
    ).toMatchObject(body);
  });
  it('preserves native usage and tool calls in the translated response', async () => {
    const response = await cloudflareTranslator.mapResponse(
      new Response(
        JSON.stringify({
          result: {
            response: '',
            tool_calls: [
              { id: 'tool', type: 'function', function: { name: 'weather', arguments: '{}' } },
            ],
            usage: { prompt_tokens: 12, completion_tokens: 4 },
          },
        }),
      ),
      attempt,
    );
    const body = await response.json();
    expect(body.usage).toEqual({ prompt_tokens: 12, completion_tokens: 4 });
    expect(body.choices[0].finish_reason).toBe('tool_calls');
    expect(body.choices[0].message.tool_calls).toHaveLength(1);
  });
  it('retains usage-only stream frames without inventing missing usage', async () => {
    const response = await cloudflareTranslator.mapResponse(
      new Response(
        'data: {"response":"hello"}\n\ndata: {"usage":{"prompt_tokens":12,"completion_tokens":4}}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      ),
      attempt,
    );
    expect(await response.text()).toContain('"prompt_tokens":12');
  });
});
