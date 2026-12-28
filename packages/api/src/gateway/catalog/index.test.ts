import { describe, expect, it } from 'vitest';
import {
  defaultGatewayProviderManifestRegistry as defaultGatewayProviderRegistry,
  listGatewayProviderManifests,
} from '@provon/gateway/providers/manifest-registry';
import {
  buildGatewayCapabilityMatrix,
  type GatewayCapabilityMatrix,
} from '@provon/gateway/providers/capabilities';
import type { GatewayProviderKeyWithCredentials } from '@provon/gateway/providers/keys';
import { createProvonProviderManifest } from '@provon/gateway/providers/provon/manifest';
import { createGatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import {
  addCustomProvidersToCatalog,
  buildGatewayModelSelectionManifest,
  buildGatewayProviderCatalog,
} from './index';

describe('gateway provider catalog', () => {
  it('is projected from the core provider manifests', () => {
    const providerIds = buildGatewayProviderCatalog().providers.map((option) => option.value);
    const coreProviderIds = listGatewayProviderManifests().map((manifest) => manifest.provider);

    expect(new Set(providerIds).size).toBe(providerIds.length);
    expect(providerIds).toEqual(coreProviderIds);
  });

  it('returns aliases, pricing providers, and serializable model patterns', () => {
    const catalog = buildGatewayProviderCatalog();
    const openai = catalog.providers.find((provider) => provider.value === 'openai');
    const qwen = catalog.providers.find((provider) => provider.value === 'qwen');
    const xai = catalog.providers.find((provider) => provider.value === 'xai');
    const nvidia = catalog.providers.find((provider) => provider.value === 'nvidia');

    expect(openai?.pricingProviders).toEqual(['external']);
    expect(
      openai?.modelPatterns?.some((pattern) =>
        new RegExp(pattern.source, pattern.flags).test('tts-1'),
      ),
    ).toBe(true);
    expect(qwen?.pricingProviders).toEqual(['external']);
    expect(xai?.aliases).toContain('x-ai');
    expect(nvidia?.aliases).toContain('nvidia_nim');
    expect(nvidia?.customBaseUrl).toBe(true);
    expect(nvidia?.iconHref).toBe('/icons/nvidia.svg');
    expect(openai?.endpoints).toEqual(expect.arrayContaining(['chat-completions']));
    expect(openai?.endpoints).not.toContain('decisions');
    expect(catalog.providers.find((provider) => provider.value === 'liquid')?.endpoints).toEqual([
      'decisions',
    ]);
  });

  it('normalizes provider aliases through the core registry', () => {
    expect(defaultGatewayProviderRegistry.normalize('x-ai')).toBe('xai');
    expect(defaultGatewayProviderRegistry.normalize('google-ai-studio')).toBe('gemini');
    expect(defaultGatewayProviderRegistry.normalize('nim')).toBe('nvidia');
    expect(defaultGatewayProviderRegistry.normalize('azure')).toBe('azure');
    expect(defaultGatewayProviderRegistry.normalize('nvidia_nim')).toBe('nvidia');
    expect(defaultGatewayProviderRegistry.normalize('together')).toBe('together');
    expect(defaultGatewayProviderRegistry.normalize('typesafe')).toBe('typesafe');
    expect(defaultGatewayProviderRegistry.normalize('jev')).toBe('typesafe');
    expect(defaultGatewayProviderRegistry.normalize('liquid-ai')).toBe('liquid');
    expect(defaultGatewayProviderRegistry.normalize('subq-ai')).toBe('subq');
  });

  it('exposes the default endpoint as a usable base URL placeholder', () => {
    const liquid = buildGatewayProviderCatalog().providers.find(
      (provider) => provider.value === 'liquid',
    );
    expect(liquid?.baseUrlPlaceholder).toBe('https://api.liquid.ai/decisions');
    expect(() => new URL(liquid!.baseUrlPlaceholder)).not.toThrow();
  });

  it('surfaces decision models only for the decisions endpoint', () => {
    const catalog = buildGatewayProviderCatalog();
    const matrix = buildGatewayCapabilityMatrix();
    const decisions = buildGatewayModelSelectionManifest({
      catalog,
      matrix,
      endpoint: 'decisions',
    });
    expect(decisions.options.find((option) => option.value === 'liquid/d1.2')).toMatchObject({
      status: 'needs-setup',
      category: 'decision',
      provider: 'liquid',
    });
    expect(decisions.options.find((option) => option.value === 'fastino/glide')).toMatchObject({
      status: 'needs-setup',
      category: 'decision',
    });
    expect(
      decisions.options.find((option) => option.value === 'typesafe/jev-latest'),
    ).toMatchObject({
      status: 'needs-setup',
      category: 'decision',
    });
    expect(decisions.options.find((option) => option.value === 'subq/subq-snap-1.2')).toMatchObject(
      {
        status: 'needs-setup',
        category: 'decision',
        provider: 'subq',
      },
    );
    expect(decisions.options.some((option) => option.value === 'auto')).toBe(false);

    const chat = buildGatewayModelSelectionManifest({
      catalog,
      matrix,
      endpoint: 'chat-completions',
    });
    expect(chat.options.some((option) => option.value === 'liquid/d1.2')).toBe(false);
    expect(chat.options.some((option) => option.value === 'typesafe/jev-latest')).toBe(false);

    const liquid = matrix.providers.find((provider) => provider.provider === 'liquid');
    expect(liquid?.endpoints.find((endpoint) => endpoint.endpoint === 'decisions')?.status).toBe(
      'native',
    );
  });

  it('adds project-defined providers without registering executable drivers', () => {
    const catalog = addCustomProvidersToCatalog(buildGatewayProviderCatalog(), [
      {
        provider: 'my-decisions',
        providerKind: 'custom',
        driverId: 'systemone',
        displayName: 'My decisions',
        modelBindings: [],
      },
      {
        provider: 'internal-kimi',
        providerKind: 'custom',
        driverId: 'openai-compatible',
        displayName: 'Internal Kimi',
        modelBindings: [],
      },
    ]);

    expect(catalog.providers[0]).toMatchObject({
      value: 'my-decisions',
      label: 'My decisions',
      providerKind: 'custom',
      driverId: 'systemone',
      iconHref: '/icons/systemone.svg',
      endpoints: ['decisions'],
    });
    expect(catalog.providers[1]).toMatchObject({
      value: 'internal-kimi',
      label: 'Internal Kimi',
      providerKind: 'custom',
      driverId: 'openai-compatible',
      iconHref: '/icons/openai-compatible.svg',
      endpoints: ['chat-completions', 'responses', 'embeddings'],
    });
  });

  it('exposes managed models without BYOK credentials or an enabled Auto Router', () => {
    const registry = createGatewayProviderManifestRegistry([
      createProvonProviderManifest(['provon/deepseek-flash', 'provon/other-model']),
    ]);
    const manifest = buildGatewayModelSelectionManifest({
      catalog: buildGatewayProviderCatalog({ providerRegistry: registry }),
      matrix: buildGatewayCapabilityMatrix({ manifests: registry.manifests }),
      runtimeSnapshot: {
        enabled: true,
        config: { providers: [], autoRouter: { enabled: false } },
      } as GatewayProjectRuntimeSnapshot,
      endpoint: 'chat-completions',
      features: ['streaming'],
    });
    for (const value of ['provon/deepseek-flash', 'provon/other-model']) {
      expect(manifest.options.find((option) => option.value === value)).toMatchObject({
        status: 'ready',
        available: true,
        source: 'catalog',
        provider: 'provon',
      });
    }
    expect(manifest.options.find((option) => option.value === 'auto')).toMatchObject({
      available: false,
      provider: '',
      source: 'auto-router',
    });
    expect(manifest.providers).toEqual([
      expect.objectContaining({ provider: 'provon', status: 'ready', readyTargetCount: 0 }),
    ]);
  });

  it('does not expose unsupported official endpoints or features as ready', () => {
    const registry = createGatewayProviderManifestRegistry([
      createProvonProviderManifest(['provon/deepseek-flash']),
    ]);
    const input = {
      catalog: buildGatewayProviderCatalog({ providerRegistry: registry }),
      matrix: buildGatewayCapabilityMatrix({ manifests: registry.manifests }),
    };
    for (const requirement of [
      { endpoint: 'embeddings' as const, features: [] },
      { endpoint: 'chat-completions' as const, features: ['vision-input' as const] },
    ]) {
      const manifest = buildGatewayModelSelectionManifest({ ...input, ...requirement });
      expect(
        manifest.options.find((option) => option.value === 'provon/deepseek-flash'),
      ).toMatchObject({
        status: 'unsupported',
        available: false,
      });
    }
  });

  it('marks Auto as unavailable when no enabled binding satisfies requested features', () => {
    const catalog = buildGatewayProviderCatalog();
    const matrix = {
      generatedAt: 1,
      endpoints: [],
      providers: [],
      keys: [
        {
          id: 'key-1',
          provider: 'openai',
          enabled: true,
          enabledCredentialCount: 1,
          endpoints: [
            {
              endpoint: 'chat-completions',
              status: 'native',
              features: ['json-mode'],
            },
          ],
          modelBindings: [
            {
              gatewayModelId: 'gpt-test',
              upstreamModelId: 'gpt-test',
              enabled: true,
              endpointTypes: ['chat-completions'],
              features: ['streaming'],
            },
          ],
        },
      ],
    } as GatewayCapabilityMatrix;
    const runtimeSnapshot = {
      enabled: true,
      config: { autoRouter: { enabled: true } },
    } as GatewayProjectRuntimeSnapshot;

    const manifest = buildGatewayModelSelectionManifest({
      catalog,
      matrix,
      runtimeSnapshot,
      endpoint: 'chat-completions',
      features: ['json-mode'],
    });

    const auto = manifest.options.find((option) => option.value === 'auto');
    expect(auto).toBeDefined();
    expect(auto?.available).toBe(false);
    expect(auto?.disabledReason).toContain('chat capabilities');
  });

  it('treats an omitted autoRouter config as enabled', () => {
    const matrix = {
      generatedAt: 1,
      endpoints: [],
      providers: [],
      keys: [
        {
          id: 'key-1',
          provider: 'openai',
          enabled: true,
          enabledCredentialCount: 1,
          endpoints: [{ endpoint: 'chat-completions', status: 'native', features: [] }],
          modelBindings: [
            {
              gatewayModelId: 'gpt-test',
              upstreamModelId: 'gpt-test',
              enabled: true,
              endpointTypes: ['chat-completions'],
              features: [],
            },
          ],
        },
      ],
    } as GatewayCapabilityMatrix;
    const runtimeSnapshot = {
      enabled: true,
      config: { providers: [] },
    } as GatewayProjectRuntimeSnapshot;

    const manifest = buildGatewayModelSelectionManifest({
      catalog: buildGatewayProviderCatalog(),
      matrix,
      runtimeSnapshot,
      endpoint: 'chat-completions',
    });

    expect(manifest.options.find((option) => option.value === 'auto')).toMatchObject({
      status: 'ready',
      available: true,
    });
  });

  it('inherits provider endpoint transport features for a narrow binding', () => {
    // A binding that only declares a model-specific feature must not hide the
    // model from a streaming playground when the provider chat endpoint
    // manifest baseline advertises streaming.
    const catalog = buildGatewayProviderCatalog();
    const matrix = {
      generatedAt: 1,
      endpoints: [],
      providers: [
        {
          provider: 'openai',
          displayName: 'OpenAI',
          priority: 1,
          openAICompatible: true,
          customBaseUrl: false,
          requiresBaseUrl: false,
          modelPatterns: [],
          features: ['streaming'],
          endpoints: [
            {
              endpoint: 'chat-completions',
              status: 'native',
              paths: ['/chat/completions'],
              features: ['streaming', 'tool-calling'],
              translated: false,
              bridgesTo: null,
              nativeEndpoint: null,
              requestShape: null,
              responseShape: null,
            },
          ],
        },
      ],
      keys: [
        {
          id: 'key-1',
          provider: 'openai',
          driverId: 'openai',
          enabled: true,
          enabledCredentialCount: 1,
          endpoints: [
            {
              endpoint: 'chat-completions',
              status: 'native',
              features: ['reasoning'],
            },
          ],
          modelBindings: [
            {
              gatewayModelId: 'gpt-test',
              upstreamModelId: 'gpt-test',
              enabled: true,
              endpointTypes: ['chat-completions'],
              features: ['reasoning'],
            },
          ],
        },
      ],
    } as unknown as GatewayCapabilityMatrix;

    const manifest = buildGatewayModelSelectionManifest({
      catalog,
      matrix,
      endpoint: 'chat-completions',
      features: ['streaming'],
    });

    expect(manifest.options.find((option) => option.value === 'openai/gpt-test')).toMatchObject({
      status: 'ready',
      available: true,
      source: 'provider-key-binding',
    });
  });

  it('exposes Chat Completions model bindings through a configured Responses bridge', () => {
    const catalog = addCustomProvidersToCatalog(buildGatewayProviderCatalog(), [
      {
        provider: 'internal-kimi',
        providerKind: 'custom',
        driverId: 'openai-compatible',
        displayName: 'Internal Kimi',
        modelBindings: [],
      },
    ]);
    const matrix = {
      generatedAt: 1,
      endpoints: [],
      providers: [],
      keys: [
        {
          id: 'key-1',
          provider: 'internal-kimi',
          displayName: 'Internal Kimi',
          enabled: true,
          enabledCredentialCount: 1,
          endpoints: [
            {
              endpoint: 'responses',
              status: 'bridged',
              bridgesTo: 'chat-completions',
              features: ['streaming'],
            },
          ],
          modelBindings: [
            {
              gatewayModelId: 'kimi-2.7-code',
              upstreamModelId: 'kimi-2.7-code',
              enabled: true,
              endpointTypes: ['chat-completions'],
              features: ['streaming'],
            },
          ],
        },
      ],
    } as GatewayCapabilityMatrix;

    const manifest = buildGatewayModelSelectionManifest({
      catalog,
      matrix,
      endpoint: 'responses',
      features: ['streaming'],
    });

    expect(manifest.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: 'internal-kimi/kimi-2.7-code',
          status: 'ready',
        }),
      ]),
    );
  });

  it('keeps an explicit chat-scoped binding out of the decisions manifest', () => {
    const catalog = buildGatewayProviderCatalog();
    const key = {
      id: 'key-openai',
      provider: 'openai',
      driverId: 'openai',
      providerKind: 'preset',
      displayName: 'OpenAI primary',
      enabled: true,
      baseUrl: null,
      authType: 'byok',
      priority: 0,
      credentials: [{ id: 'credential-openai', enabled: true }],
      modelBindings: [
        {
          id: 'binding-gpt-fast',
          keyId: 'key-openai',
          gatewayModelId: 'gpt-6.2-astra-fast',
          normalizedGatewayModelId: 'gpt-6.2-astra-fast',
          upstreamModelId: 'gpt-6.2-astra-fast',
          normalizedUpstreamModelId: 'gpt-6.2-astra-fast',
          endpointTypes: ['chat-completions', 'responses'],
          features: [],
          metadata: {},
          source: 'manual',
          enabled: true,
        },
      ],
    } as unknown as GatewayProviderKeyWithCredentials;
    const matrix = buildGatewayCapabilityMatrix({
      manifests: defaultGatewayProviderRegistry.manifests,
      keys: [key],
    });

    const chat = buildGatewayModelSelectionManifest({
      catalog,
      matrix,
      endpoint: 'chat-completions',
    });
    const decisions = buildGatewayModelSelectionManifest({
      catalog,
      matrix,
      endpoint: 'decisions',
    });

    expect(chat.options.some((option) => option.value === 'openai/gpt-6.2-astra-fast')).toBe(true);
    expect(decisions.options.some((option) => option.value === 'openai/gpt-6.2-astra-fast')).toBe(
      false,
    );
  });
});
