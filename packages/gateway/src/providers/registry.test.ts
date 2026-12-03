import { describe, expect, it } from 'vitest';
import type { GatewayProviderEndpoint } from './types.js';
import { defaultGatewayProviderManifestRegistry } from './manifest-registry.js';
import { createDeploymentProviderRegistry, defaultGatewayProviderRegistry } from './registry.js';

describe('Gateway provider registry', () => {
  it('shares manifest records without loading drivers through the manifest registry', () => {
    expect(defaultGatewayProviderManifestRegistry.manifests).toHaveLength(
      defaultGatewayProviderRegistry.manifests.length,
    );
    for (const manifest of defaultGatewayProviderManifestRegistry.manifests) {
      expect(defaultGatewayProviderRegistry.manifest(manifest.provider)).toBe(manifest);
    }
  });

  it('registers provider drivers with manifests and protocol adapters', () => {
    const driver = defaultGatewayProviderRegistry.driver('anthropic');

    expect(driver?.id).toBe('anthropic');
    expect(driver?.manifest.authScheme.kind).toBe('anthropic');
    expect(driver?.adapter).toBeDefined();
    expect(defaultGatewayProviderRegistry.manifest('openai')?.authScheme.kind).toBe('bearer');
    expect(defaultGatewayProviderRegistry.manifest('nvidia_nim')?.provider).toBe('nvidia');
    expect(defaultGatewayProviderRegistry.manifest('nvidia')?.defaultBaseUrl).toBe(
      'https://integrate.api.nvidia.com/v1',
    );
    expect(defaultGatewayProviderRegistry.manifest('gemini')?.authScheme.kind).toBe('header');
    expect(defaultGatewayProviderRegistry.manifest('cohere')?.openAICompatible).toBe(false);
    expect(defaultGatewayProviderRegistry.manifest('workers-ai')?.provider).toBe('cloudflare');
    expect(defaultGatewayProviderRegistry.manifest('azure')?.provider).toBe('azure');
    expect(defaultGatewayProviderRegistry.manifest('gemini')?.capabilities.features).toContain(
      'json-mode',
    );
    expect(providerSupportsEndpoint('anthropic', 'responses')).toBe(true);
    expect(providerSupportsEndpoint('cloudflare', 'image-generations')).toBe(true);
    expect(providerSupportsEndpoint('openai', 'image-generations')).toBe(true);
    expect(providerSupportsEndpoint('openai', 'image-edits')).toBe(true);
    expect(providerSupportsEndpoint('openai', 'image-variations')).toBe(true);
    expect(providerSupportsEndpoint('openai', 'video-extensions')).toBe(true);
    expect(providerSupportsEndpoint('openai', 'video-edits')).toBe(true);
    expect(providerSupportsEndpoint('openai', 'videos')).toBe(true);
    expect(providerSupportsEndpoint('openai-compatible', 'image-generations')).toBe(true);
    expect(providerSupportsEndpoint('openai-compatible', 'image-edits')).toBe(true);
    expect(providerSupportsEndpoint('openai-compatible', 'image-variations')).toBe(true);
    expect(providerSupportsEndpoint('openai-compatible', 'video-extensions')).toBe(true);
    expect(providerSupportsEndpoint('openai-compatible', 'video-edits')).toBe(true);
    expect(providerSupportsEndpoint('openai-compatible', 'videos')).toBe(true);
    expect(providerSupportsEndpoint('nvidia', 'chat-completions')).toBe(true);
    expect(providerSupportsEndpoint('nvidia', 'image-generations')).toBe(false);
    expect(providerSupportsEndpoint('groq', 'videos')).toBe(false);
    expect(providerSupportsEndpoint('groq', 'video-edits')).toBe(false);
  });
});

describe('deployment provider registry official catalog seam', () => {
  it('hides the managed provon provider when no managed model list is supplied', () => {
    const registry = createDeploymentProviderRegistry();
    expect(registry.manifest('provon')).toBeNull();
  });

  it('exposes exactly the supplied managed models on the managed provon manifest', () => {
    const registry = createDeploymentProviderRegistry({
      managedModels: ['provon/gpt-4o', 'provon/claude-sonnet'],
    });
    const manifest = registry.manifest('provon');
    expect(manifest?.managed).toBe(true);
    expect(manifest?.catalog?.models.map((model) => model.id)).toEqual([
      'provon/gpt-4o',
      'provon/claude-sonnet',
    ]);
  });

  it('keeps the managed provider hidden for an explicitly empty catalog', () => {
    expect(createDeploymentProviderRegistry({ managedModels: [] }).manifest('provon')).toBeNull();
  });
});

function providerSupportsEndpoint(provider: string, endpoint: GatewayProviderEndpoint): boolean {
  return Boolean(
    defaultGatewayProviderRegistry
      .manifest(provider)
      ?.capabilities.endpoints.some((capability) => capability.endpoint === endpoint),
  );
}
