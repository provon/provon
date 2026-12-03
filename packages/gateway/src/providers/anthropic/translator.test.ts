import { describe, expect, it } from 'vitest';
import type { GatewayAttempt } from '../../attempt/types.js';
import { defaultGatewayProviderRegistry } from '../registry.js';
import { providerTranslationForAttempt } from '../translator.js';
import { sseData } from '../../http/streams.js';
import { anthropicTranslationFixtures } from './__fixtures__/messages.js';
import type { TranslationCase } from './__fixtures__/messages.js';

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
  'anthropic translates multimodal tool-use chat requests and responses': (body) => {
    expect(body).toMatchObject({
      model: 'claude-3-5-sonnet-latest',
      max_tokens: 64,
      tool_choice: {
        type: 'tool',
        name: 'lookup',
        disable_parallel_tool_use: true,
      },
      tools: [
        {
          name: 'lookup',
          description: 'Lookup a value',
          input_schema: {
            type: 'object',
            properties: { q: { type: 'string' } },
            required: ['q'],
          },
        },
      ],
    });
    const messages = asRecordArray(body.messages);
    expect(messages[0]).toMatchObject({
      role: 'user',
      content: [
        { type: 'text', text: 'Lookup this screenshot.' },
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: 'aGVsbG8=',
          },
        },
      ],
    });
    expect(messages[1]).toMatchObject({
      role: 'assistant',
      content: [
        { type: 'text', text: 'I need a lookup.' },
        { type: 'tool_use', id: 'call_lookup', name: 'lookup', input: { q: 'hello' } },
      ],
    });
    expect(messages[2]).toMatchObject({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'call_lookup',
          content: '{"answer":"world"}',
        },
      ],
    });
  },
};

const mappedBodyChecks: Record<string, (body: FixtureJsonObject) => void> = {
  'anthropic translates chat completions requests and responses': (body) => {
    expect(body).toMatchObject({
      id: 'msg_anthropic',
      object: 'chat.completion',
      model: 'claude-3-5-sonnet-latest',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Hi' },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: 6,
        completion_tokens: 2,
        total_tokens: 8,
        cache_read_input_tokens: 1,
        prompt_tokens_details: { cached_tokens: 1 },
      },
    });
  },
  'anthropic translates responses API to messages and back': (body) => {
    expect(body).toMatchObject({
      id: 'msg_response',
      object: 'response',
      status: 'completed',
      model: 'claude-3-5-haiku-latest',
      output_text: 'Hi',
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    });
    expect(asRecordArray(body.output)[0]).toMatchObject({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Hi', annotations: [] }],
    });
  },
  'anthropic translates multimodal tool-use chat requests and responses': (body) => {
    const choice = asRecordArray(body.choices)[0]!;
    const message = asRecord(choice.message);
    const toolCall = asRecordArray(message.tool_calls)[0]!;
    expect(choice.finish_reason).toBe('tool_calls');
    expect(message.content).toBe('I will check.');
    expect(toolCall).toMatchObject({
      id: 'toolu_lookup',
      type: 'function',
      function: { name: 'lookup' },
    });
    expect(JSON.parse(String(asRecord(toolCall.function).arguments))).toEqual({ q: 'hello' });
  },
};

const streamChecks: Record<string, (events: Array<FixtureJsonObject | '[DONE]'>) => void> = {
  'anthropic translates streaming messages to OpenAI chunks': (events) => {
    expect(events).toHaveLength(4);
    expect(events[0]).toMatchObject({
      id: 'msg_stream',
      object: 'chat.completion.chunk',
      model: 'claude-3-5-sonnet-latest',
      choices: [{ delta: { role: 'assistant' }, finish_reason: null }],
      usage: { prompt_tokens: 5 },
    });
    expect(events[1]).toMatchObject({
      choices: [{ delta: { content: 'Hi' }, finish_reason: null }],
    });
    expect(events[2]).toMatchObject({
      choices: [{ delta: {}, finish_reason: 'stop' }],
      usage: { completion_tokens: 2 },
    });
    expect(events[3]).toBe('[DONE]');
  },
};

runTranslationFixtures('anthropic', anthropicTranslationFixtures);

describe('Anthropic translator', () => {
  it('maps OpenAI chat completions to Anthropic messages requests', () => {
    const anthropicAttempt = attempt({
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-latest',
      requestedModel: 'anthropic/claude-3-5-sonnet-latest',
    });
    const prepared = providerTranslationForAttempt(anthropicAttempt).prepare({
      attempt: anthropicAttempt,
      requestUrl: 'https://provon.test/gateway/v1/chat/completions',
      incomingHeaders: new Headers({ authorization: 'Bearer provon-key' }),
      bodyText: JSON.stringify({
        model: 'anthropic/claude-3-5-sonnet-latest',
        messages: [
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'Hello' },
        ],
        max_tokens: 123,
      }),
    });

    expect(prepared.url).toBe('https://api.anthropic.com/v1/messages');
    expect(prepared.responseShape).toBe('openai');
    expect(prepared.headers.get('x-api-key')).toBe('sk-test');
    expect(prepared.headers.get('anthropic-version')).toBe('2023-06-01');
    expect(JSON.parse(prepared.bodyText)).toEqual({
      model: 'claude-3-5-sonnet-latest',
      messages: [{ role: 'user', content: 'Hello' }],
      system: 'Be concise.',
      max_tokens: 123,
    });
  });

  it('maps OpenAI responses requests to Anthropic messages requests and responses', async () => {
    const anthropicAttempt = attempt({
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-latest',
      requestedModel: 'anthropic/claude-3-5-sonnet-latest',
      path: '/responses',
    });
    const adapter = providerTranslationForAttempt(anthropicAttempt);
    const prepared = adapter.prepare({
      attempt: anthropicAttempt,
      requestUrl: 'https://provon.test/gateway/v1/responses',
      incomingHeaders: new Headers({ authorization: 'Bearer provon-key' }),
      bodyText: JSON.stringify({
        model: 'anthropic/claude-3-5-sonnet-latest',
        instructions: 'Be concise.',
        input: 'Hello',
        max_output_tokens: 123,
      }),
    });

    expect(prepared.url).toBe('https://api.anthropic.com/v1/messages');
    expect(prepared.responseShape).toBe('openai');
    expect(JSON.parse(prepared.bodyText)).toEqual({
      model: 'claude-3-5-sonnet-latest',
      messages: [{ role: 'user', content: 'Hello' }],
      system: 'Be concise.',
      max_tokens: 123,
    });

    const mapped = await adapter.mapResponse(
      new Response(
        JSON.stringify({
          id: 'msg_1',
          model: 'claude-3-5-sonnet-latest',
          content: [{ type: 'text', text: 'Hi' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 3, output_tokens: 2 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
      anthropicAttempt,
    );
    const body = await mapped.json();

    expect(body).toMatchObject({
      id: 'msg_1',
      object: 'response',
      status: 'completed',
      model: 'claude-3-5-sonnet-latest',
      output_text: 'Hi',
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    });
    expect(body.output[0]).toMatchObject({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Hi' }],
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
