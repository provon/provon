import { describe, expect, it, vi } from 'vitest';
import {
  defaultGatewayProviderManifestRegistry,
  getGatewayProviderManifest,
  listGatewayProviderManifests,
  normalizeProviderName,
} from './manifest-registry.js';

describe('Gateway provider manifest registry', () => {
  it('declares provider manifests with endpoint capability metadata', () => {
    for (const manifest of defaultGatewayProviderManifestRegistry.manifests) {
      expect(manifest.capabilities.endpoints.length, manifest.provider).toBeGreaterThan(0);
      expect(new Set(manifest.capabilities.endpoints.map((entry) => entry.endpoint)).size).toBe(
        manifest.capabilities.endpoints.length,
      );
      for (const endpoint of manifest.capabilities.endpoints) {
        expect(endpoint.paths.length, `${manifest.provider}:${endpoint.endpoint}`).toBeGreaterThan(
          0,
        );
        expect(endpoint.paths.every((path) => path.startsWith('/'))).toBe(true);
      }
    }
    expect(listGatewayProviderManifests()).toBe(defaultGatewayProviderManifestRegistry.manifests);
  });

  it('resolves provider aliases to the owning manifest', () => {
    expect(normalizeProviderName('nvidia_nim')).toBe('nvidia');
    expect(normalizeProviderName('  OpenAI ')).toBe('openai');
    expect(getGatewayProviderManifest('workers-ai')?.provider).toBe('cloudflare');
    expect(getGatewayProviderManifest('nvidia')?.defaultBaseUrl).toBe(
      'https://integrate.api.nvidia.com/v1',
    );
  });

  it('reports unknown providers without failing normalization', () => {
    expect(getGatewayProviderManifest('no-such-provider')).toBeNull();
    expect(normalizeProviderName('no-such-provider')).toBe('no-such-provider');
    expect(defaultGatewayProviderManifestRegistry.isKnownProvider('no-such-provider')).toBe(false);
    expect(defaultGatewayProviderManifestRegistry.priority('no-such-provider')).toBe(1000);
  });

  it('infers providers from model patterns and falls back to OpenAI-compatible ones', () => {
    expect(
      defaultGatewayProviderManifestRegistry.inferProviders('claude-3-5-sonnet-latest'),
    ).toEqual(['anthropic']);
    expect(defaultGatewayProviderManifestRegistry.inferProviders('unmapped-model')).toContain(
      'openai',
    );
  });

  it('loads without the driver table so read-only catalogs never start a translator', async () => {
    vi.resetModules();
    vi.doMock('./drivers.js', () => {
      throw new Error('manifest metadata must not load provider drivers');
    });

    const metadataOnly = await import('./manifest-registry.js');

    expect(metadataOnly.listGatewayProviderManifests().length).toBeGreaterThan(0);
    vi.doUnmock('./drivers.js');
  });
});
