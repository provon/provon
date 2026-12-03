import { describe, expect, it } from 'vitest';
import {
  assertAllowedGatewayEndpointConfig,
  assertAllowedGatewayProviderBaseUrl,
  normalizeGatewayProviderBaseUrl,
} from './base-url-policy.js';

describe('Gateway provider base URL policy', () => {
  it('keeps managed provider hosts fixed', () => {
    expect(normalizeGatewayProviderBaseUrl('openai', 'https://api.openai.com/proxy/v1')).toBe(
      'https://api.openai.com/proxy/v1',
    );
    expect(() => normalizeGatewayProviderBaseUrl('openai', 'https://openai.example/v1')).toThrow(
      /fixed official endpoint/,
    );
  });

  it('requires custom providers to configure an explicit base URL', () => {
    expect(() => normalizeGatewayProviderBaseUrl('openai-compatible', '')).toThrow(
      /requires a base URL/,
    );
    expect(normalizeGatewayProviderBaseUrl('openai-compatible', 'https://models.example/v1/')).toBe(
      'https://models.example/v1',
    );
    expect(() => normalizeGatewayProviderBaseUrl('custom', 'https://models.example/v1/')).toThrow(
      /Unknown gateway provider/,
    );
  });

  it('allows NVIDIA NIM to use its hosted endpoint or a custom public base URL', async () => {
    expect(normalizeGatewayProviderBaseUrl('nvidia', '')).toBeUndefined();
    expect(normalizeGatewayProviderBaseUrl('nvidia_nim', 'https://nim.example/v1/')).toBe(
      'https://nim.example/v1',
    );

    await expect(
      assertAllowedGatewayProviderBaseUrl('nvidia', 'https://nim.example/v1', {
        resolveHostname: async () => ['8.8.8.8'],
      }),
    ).resolves.toBeUndefined();
  });

  it('rejects private, loopback, internal and metadata custom hosts', async () => {
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'http://127.0.0.1:11434/v1'),
    ).rejects.toThrow(/public IP/);
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'http://10.0.0.8/v1'),
    ).rejects.toThrow(/public IP/);
    await expect(
      assertAllowedGatewayProviderBaseUrl(
        'openai-compatible',
        'https://metadata.google.internal/v1',
      ),
    ).rejects.toThrow(/public hostname/);
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'http://169.254.169.254/v1'),
    ).rejects.toThrow(/public IP/);
  });

  it('validates DNS answers for custom provider hosts', async () => {
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'https://models.example/v1', {
        resolveHostname: async () => ['192.168.1.10'],
      }),
    ).rejects.toThrow(/public IP/);

    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'https://models.example/v1', {
        resolveHostname: async () => ['8.8.8.8'],
      }),
    ).resolves.toBeUndefined();
  });

  it('limits configurable endpoint bridges to the OpenAI-compatible driver', async () => {
    const config = {
      mode: 'base-url' as const,
      baseUrl: 'https://models.example/v1',
      enabledEndpoints: ['chat-completions' as const],
      endpointBridges: { responses: 'chat-completions' as const },
    };

    await expect(
      assertAllowedGatewayEndpointConfig('openai-compatible', config),
    ).resolves.toBeUndefined();
    await expect(assertAllowedGatewayEndpointConfig('anthropic', config)).rejects.toThrow(
      /only supported by the OpenAI-compatible driver/,
    );
  });

  it('rejects when a hostname resolves to no addresses', async () => {
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'https://models.example/v1', {
        resolveHostname: async () => [],
      }),
    ).rejects.toThrow(/did not resolve/);
  });

  it('fails closed when DNS resolution itself errors', async () => {
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'https://models.example/v1', {
        resolveHostname: async () => {
          throw new Error('ENOTFOUND');
        },
      }),
    ).rejects.toThrow('ENOTFOUND');
  });

  it('rejects when any resolved address is private despite other public answers', async () => {
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'https://models.example/v1', {
        resolveHostname: async () => ['8.8.8.8', '10.0.0.1'],
      }),
    ).rejects.toThrow(/public IP/);
  });

  it('rejects private and link-local IPv6 answers', async () => {
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'https://models.example/v1', {
        resolveHostname: async () => ['fc00::1'],
      }),
    ).rejects.toThrow(/public IP/);
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'https://models.example/v1', {
        resolveHostname: async () => ['fe80::1'],
      }),
    ).rejects.toThrow(/public IP/);
  });

  it('rejects IPv4-mapped private IPv6 answers', async () => {
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai-compatible', 'https://models.example/v1', {
        resolveHostname: async () => ['::ffff:127.0.0.1'],
      }),
    ).rejects.toThrow(/public IP/);
  });

  it('never invokes the resolver for fixed managed providers', async () => {
    let called = 0;
    await expect(
      assertAllowedGatewayProviderBaseUrl('openai', 'https://api.openai.com/v1', {
        resolveHostname: async () => {
          called += 1;
          return [];
        },
      }),
    ).resolves.toBeUndefined();
    expect(called).toBe(0);
  });
});
