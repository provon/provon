import { describe, expect, it } from 'vitest';
import type { GatewayAttempt } from '../../attempt/types.js';
import { gatewayEndpointForPath } from '../endpoints.js';
import { defaultGatewayProviderManifestRegistry } from '../manifest-registry.js';
import { GATEWAY_DECISION_PROVIDER_MODEL_CATALOG } from '../../models/decision-model-catalog.js';
import { systemOneTranslator, upstreamModelForAttempt } from './translator.js';

function attempt(input: {
  provider: string;
  upstreamModel: string | null;
  path?: string;
}): GatewayAttempt {
  return {
    index: 0,
    source: `${input.provider}/byok`,
    authType: 'byok',
    provider: input.provider,
    upstream: { provider: input.provider, authType: 'byok', apiKey: 'test' },
    requestedModel: input.upstreamModel,
    gatewayModel: input.upstreamModel,
    upstreamModel: input.upstreamModel,
    path: input.path ?? '/decisions',
    priority: 0,
    circuitKey: `${input.provider}:test`,
  };
}

describe('System One decisions endpoint', () => {
  it('maps decision aliases to one endpoint family', () => {
    expect(gatewayEndpointForPath('/decisions')).toBe('decisions');
    expect(gatewayEndpointForPath('/v1/decisions')).toBe('decisions');
    expect(gatewayEndpointForPath('/systemone')).toBe('decisions');
    expect(gatewayEndpointForPath('/v1/systemone')).toBe('decisions');
    expect(gatewayEndpointForPath('/gateway/v1/systemone')).toBe('decisions');
  });
});

describe('systemOneTranslator', () => {
  it('sends every provider to its System One path', () => {
    expect(
      systemOneTranslator.path({
        attempt: attempt({ provider: 'liquid', upstreamModel: 'd1.2' }),
        bodyText: '',
      }),
    ).toBe('/v1/systemone');
  });

  it('drops the Gateway provider prefix for Liquid, Typesafe, and SubQ', () => {
    expect(upstreamModelForAttempt(attempt({ provider: 'liquid', upstreamModel: 'd1.2' }))).toBe(
      'd1.2',
    );
    expect(
      upstreamModelForAttempt(attempt({ provider: 'liquid', upstreamModel: 'liquid/d1.2-ultra' })),
    ).toBe('d1.2-ultra');
    expect(
      upstreamModelForAttempt(attempt({ provider: 'typesafe', upstreamModel: 'jev-latest' })),
    ).toBe('jev-latest');
    expect(
      upstreamModelForAttempt(
        attempt({ provider: 'typesafe', upstreamModel: 'typesafe/jev-latest' }),
      ),
    ).toBe('jev-latest');
    expect(
      upstreamModelForAttempt(attempt({ provider: 'subq', upstreamModel: 'subq-snap-1.2' })),
    ).toBe('subq-snap-1.2');
    expect(
      upstreamModelForAttempt(
        attempt({ provider: 'subq', upstreamModel: 'subq/subq-snap-latest' }),
      ),
    ).toBe('subq-snap-latest');
  });

  it('keeps a single Fastino provider segment on the upstream model', () => {
    expect(upstreamModelForAttempt(attempt({ provider: 'fastino', upstreamModel: 'glide' }))).toBe(
      'fastino/glide',
    );
    expect(
      upstreamModelForAttempt(attempt({ provider: 'fastino', upstreamModel: 'fastino/GLiDE' })),
    ).toBe('fastino/glide');
    expect(
      upstreamModelForAttempt(attempt({ provider: 'fastino', upstreamModel: 'fastino/glide' })),
    ).toBe('fastino/glide');
    expect(
      upstreamModelForAttempt(
        attempt({ provider: 'fastino', upstreamModel: 'fastino/fastino/glide' }),
      ),
    ).toBe('fastino/glide');
  });

  it('rewrites only the model field in the request body', () => {
    const body = JSON.stringify({
      model: 'liquid/d1.2',
      state: 'signed out',
      questions: { urgent: { type: 'noul', instructions: 'Is it urgent?' } },
    });
    const translated = systemOneTranslator.body({
      attempt: attempt({ provider: 'liquid', upstreamModel: 'd1.2' }),
      bodyText: body,
      body: JSON.parse(body) as Record<string, unknown>,
    });
    expect(JSON.parse(translated)).toEqual({
      model: 'd1.2',
      state: 'signed out',
      questions: { urgent: { type: 'noul', instructions: 'Is it urgent?' } },
    });
  });
});

describe('decision provider manifests', () => {
  it('registers Liquid, Fastino, Typesafe, and SubQ with decisions capabilities', () => {
    for (const provider of ['liquid', 'fastino', 'typesafe', 'subq']) {
      const manifest = defaultGatewayProviderManifestRegistry.manifest(provider);
      expect(manifest?.provider).toBe(provider);
      expect(manifest?.capabilities.endpoints.map((entry) => entry.endpoint)).toEqual([
        'decisions',
      ]);
      expect(manifest?.catalog?.models.every((model) => model.category === 'decision')).toBe(true);
    }
    expect(defaultGatewayProviderManifestRegistry.manifest('jev')?.provider).toBe('typesafe');
    expect(defaultGatewayProviderManifestRegistry.manifest('liquid-ai')?.provider).toBe('liquid');
    expect(defaultGatewayProviderManifestRegistry.manifest('subq-ai')?.provider).toBe('subq');
    expect(defaultGatewayProviderManifestRegistry.manifest('subquadratic')?.provider).toBe('subq');
    expect(defaultGatewayProviderManifestRegistry.manifest('subq')).toMatchObject({
      displayName: 'SubQ',
      defaultBaseUrl: 'https://api.subq.ai',
    });
    expect(defaultGatewayProviderManifestRegistry.manifest('systemone')).toMatchObject({
      provider: 'systemone',
      displayName: 'SystemOne-compatible',
      customBaseUrl: true,
      requiresBaseUrl: true,
    });
    expect(
      defaultGatewayProviderManifestRegistry
        .manifest('systemone')
        ?.capabilities.endpoints.map((entry) => entry.endpoint),
    ).toEqual(['decisions']);
  });

  it('exposes prefixed decision model ids in the provider catalog', () => {
    expect(GATEWAY_DECISION_PROVIDER_MODEL_CATALOG.liquid?.models.map((model) => model.id)).toEqual(
      ['liquid/d1.2', 'liquid/d1.2-ultra'],
    );
    expect(
      GATEWAY_DECISION_PROVIDER_MODEL_CATALOG.fastino?.models.map((model) => model.id),
    ).toEqual(['fastino/glide']);
    expect(
      GATEWAY_DECISION_PROVIDER_MODEL_CATALOG.typesafe?.models.map((model) => model.id),
    ).toEqual(['typesafe/jev-latest']);
    expect(GATEWAY_DECISION_PROVIDER_MODEL_CATALOG.subq?.models.map((model) => model.id)).toEqual([
      'subq/subq-snap-1.2',
      'subq/subq-snap-latest',
    ]);
  });
});
