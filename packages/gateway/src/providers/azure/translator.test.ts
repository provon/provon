import { describe, expect, it } from 'vitest';
import type { GatewayAttempt } from '../../attempt/types.js';
import { defaultGatewayProviderRegistry } from '../registry.js';
import { providerTranslationForAttempt } from '../translator.js';
import { sseData } from '../../http/streams.js';
import { azureTranslationFixtures } from './__fixtures__/deployments.js';
import type { TranslationCase } from './__fixtures__/deployments.js';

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

const preparedBodyChecks: Record<string, (body: FixtureJsonObject) => void> = {
  'azure translates model to deployment path': (body) => {
    expect(body).toEqual({ messages: [{ role: 'user', content: 'Hello' }] });
    expect(body).not.toHaveProperty('model');
  },
};

const mappedBodyChecks: Record<string, (body: FixtureJsonObject) => void> = {};

const streamChecks: Record<string, (events: Array<FixtureJsonObject | '[DONE]'>) => void> = {};

runTranslationFixtures('azure', azureTranslationFixtures);

describe('Azure translator', () => {
  it('maps OpenAI chat completions to Azure deployment requests', () => {
    const azureAttempt = attempt({
      provider: 'azure',
      model: 'gpt-4o-mini-prod',
      requestedModel: 'azure/gpt-4o-mini-prod',
      upstream: {
        provider: 'azure',
        apiKey: 'azure-key',
        authType: 'byok',
        baseUrl: 'https://provon-openai.openai.azure.com',
        headers: { 'api-version': '2025-01-01-preview' },
      },
    });
    const prepared = providerTranslationForAttempt(azureAttempt).prepare({
      attempt: azureAttempt,
      requestUrl: 'https://provon.test/gateway/v1/chat/completions?trace=1',
      incomingHeaders: new Headers({ authorization: 'Bearer provon-key' }),
      bodyText: JSON.stringify({
        model: 'azure/gpt-4o-mini-prod',
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    });

    expect(prepared.url).toBe(
      'https://provon-openai.openai.azure.com/openai/deployments/gpt-4o-mini-prod/chat/completions?api-version=2025-01-01-preview&trace=1',
    );
    expect(prepared.headers.get('api-key')).toBe('azure-key');
    expect(JSON.parse(prepared.bodyText)).not.toHaveProperty('model');
  });

  it('maps Azure Realtime requests to the GA v1 endpoint', () => {
    const azureAttempt = attempt({
      provider: 'azure',
      model: 'gpt-realtime-prod',
      requestedModel: 'azure/gpt-realtime-prod',
      path: '/realtime/client_secrets',
      upstream: {
        provider: 'azure',
        apiKey: 'azure-key',
        authType: 'byok',
        baseUrl: 'https://provon-openai.openai.azure.com',
      },
    });
    const prepared = providerTranslationForAttempt(azureAttempt).prepare({
      attempt: azureAttempt,
      requestUrl: 'https://provon.test/gateway/v1/realtime/client_secrets',
      incomingHeaders: new Headers({ authorization: 'Bearer provon-key' }),
      bodyText: JSON.stringify({ session: { model: 'azure/gpt-realtime-prod' } }),
    });

    expect(prepared.url).toBe(
      'https://provon-openai.openai.azure.com/openai/v1/realtime/client_secrets',
    );
    expect(prepared.headers.get('api-key')).toBe('azure-key');
    expect(JSON.parse(prepared.bodyText).session).toMatchObject({
      type: 'realtime',
      model: 'gpt-realtime-prod',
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
