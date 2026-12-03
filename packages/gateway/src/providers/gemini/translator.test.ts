import { describe, expect, it } from 'vitest';
import type { GatewayAttempt } from '../../attempt/types.js';
import { defaultGatewayProviderRegistry } from '../registry.js';
import { providerTranslationForAttempt } from '../translator.js';
import { sseData } from '../../http/streams.js';
import { geminiTranslationFixtures } from './__fixtures__/generate-content.js';
import type { TranslationCase } from './__fixtures__/generate-content.js';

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

function asRecord(value: unknown): FixtureJsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as FixtureJsonObject;
}

function asRecordArray(value: unknown): FixtureJsonObject[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

const preparedBodyChecks: Record<string, (body: FixtureJsonObject) => void> = {
  'gemini translates chat completions tools and json mode': (body) => {
    expect(body).toMatchObject({
      contents: [
        {
          role: 'user',
          parts: [
            { text: 'Lookup hello' },
            { inlineData: { mimeType: 'image/png', data: 'aGVsbG8=' } },
          ],
        },
      ],
      systemInstruction: { parts: [{ text: 'Return JSON.' }] },
      generationConfig: {
        maxOutputTokens: 64,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'object',
          properties: { answer: { type: 'string' } },
          required: ['answer'],
        },
      },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'lookup',
              description: 'Lookup a term',
              parameters: {
                type: 'object',
                properties: { q: { type: 'string' } },
                required: ['q'],
              },
            },
          ],
        },
      ],
    });
  },
  'gemini translates OpenAI tool call turns into function parts': (body) => {
    expect(body).toMatchObject({
      contents: [
        { role: 'user', parts: [{ text: 'Lookup hello' }] },
        { role: 'model', parts: [{ functionCall: { name: 'lookup', args: { q: 'hello' } } }] },
        {
          role: 'function',
          parts: [{ functionResponse: { name: 'lookup', response: { answer: 'world' } } }],
        },
      ],
      toolConfig: {
        functionCallingConfig: {
          mode: 'ANY',
          allowedFunctionNames: ['lookup'],
        },
      },
    });
  },
};

const mappedBodyChecks: Record<string, (body: FixtureJsonObject) => void> = {
  'gemini translates chat completions tools and json mode': (body) => {
    const choice = asRecordArray(body.choices)[0]!;
    const message = asRecord(choice.message);
    const toolCall = asRecordArray(message.tool_calls)[0]!;
    const fn = asRecord(toolCall.function);

    expect(choice).toMatchObject({ index: 0, finish_reason: 'stop' });
    expect(toolCall).toMatchObject({ type: 'function' });
    expect(fn.name).toBe('lookup');
    expect(JSON.parse(String(fn.arguments))).toEqual({ q: 'hello' });
    expect(body.usage).toEqual({
      prompt_tokens: 7,
      completion_tokens: 3,
      total_tokens: 10,
    });
  },
  'gemini translates responses API to generateContent and back': (body) => {
    expect(body).toMatchObject({
      object: 'response',
      output_text: 'Hi',
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    });
  },
  'gemini translates embeddings requests and responses': (body) => {
    expect(body).toEqual({
      object: 'list',
      model: 'text-embedding-004',
      data: [
        { object: 'embedding', index: 0, embedding: [0.1, 0.2] },
        { object: 'embedding', index: 1, embedding: [0.3, 0.4] },
      ],
      usage: { prompt_tokens: 0, total_tokens: 0 },
    });
  },
};

const streamChecks: Record<string, (events: Array<FixtureJsonObject | '[DONE]'>) => void> = {};

runTranslationFixtures('gemini', geminiTranslationFixtures);

describe('Gemini translator', () => {
  it('maps OpenAI chat completions to Gemini native generateContent requests and responses', async () => {
    const geminiAttempt = attempt({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      requestedModel: 'google/gemini-2.5-flash',
    });
    const adapter = providerTranslationForAttempt(geminiAttempt);
    const prepared = adapter.prepare({
      attempt: geminiAttempt,
      requestUrl: 'https://provon.test/gateway/v1/chat/completions',
      incomingHeaders: new Headers({ authorization: 'Bearer provon-key' }),
      bodyText: JSON.stringify({
        model: 'google/gemini-2.5-flash',
        messages: [
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'Hello' },
        ],
        max_tokens: 64,
      }),
    });

    expect(prepared.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect(prepared.headers.get('x-goog-api-key')).toBe('sk-test');
    expect(JSON.parse(prepared.bodyText)).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
      systemInstruction: { parts: [{ text: 'Be concise.' }] },
      generationConfig: { maxOutputTokens: 64 },
    });

    const mapped = await adapter.mapResponse(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: 'Hi' }] },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: {
            promptTokenCount: 3,
            candidatesTokenCount: 2,
            totalTokenCount: 5,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
      geminiAttempt,
    );
    const body = await mapped.json();

    expect(body.choices[0].message.content).toBe('Hi');
    expect(body.choices[0].finish_reason).toBe('stop');
    expect(body.usage).toEqual({
      prompt_tokens: 3,
      completion_tokens: 2,
      total_tokens: 5,
    });
  });

  it('maps OpenAI responses requests to Gemini native generateContent requests and responses', async () => {
    const geminiAttempt = attempt({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      requestedModel: 'gemini/gemini-2.5-flash',
      path: '/responses',
    });
    const adapter = providerTranslationForAttempt(geminiAttempt);
    const prepared = adapter.prepare({
      attempt: geminiAttempt,
      requestUrl: 'https://provon.test/gateway/v1/responses',
      incomingHeaders: new Headers({ authorization: 'Bearer provon-key' }),
      bodyText: JSON.stringify({
        model: 'gemini/gemini-2.5-flash',
        instructions: 'Use short answers.',
        input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }],
        max_output_tokens: 64,
      }),
    });

    expect(prepared.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect(JSON.parse(prepared.bodyText)).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
      systemInstruction: { parts: [{ text: 'Use short answers.' }] },
      generationConfig: { maxOutputTokens: 64 },
    });

    const mapped = await adapter.mapResponse(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Hi' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
      geminiAttempt,
    );
    const body = await mapped.json();

    expect(body.object).toBe('response');
    expect(body.output_text).toBe('Hi');
    expect(body.usage).toEqual({ input_tokens: 3, output_tokens: 2, total_tokens: 5 });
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
