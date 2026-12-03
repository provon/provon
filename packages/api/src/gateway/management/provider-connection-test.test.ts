import { describe, expect, it, vi } from 'vitest';
import { testGatewayProviderConnection } from './provider-connection-test.js';

const baseInput = {
  providerId: 'custom-test',
  driverId: 'openai-compatible',
  endpointConfig: {
    mode: 'exact-url' as const,
    endpointUrls: { 'chat-completions': 'https://models.example/v1/chat' },
  },
  authScheme: { kind: 'bearer' } as const,
  model: 'gpt-4o',
};

describe('testGatewayProviderConnection outbound policy', () => {
  it('rejects a hostname resolving to a private address before any fetch', async () => {
    const fetchImpl = vi.fn();

    await expect(
      testGatewayProviderConnection({
        ...baseInput,
        fetchImpl,
        baseUrlPolicy: { resolveHostname: async () => ['10.0.0.5'] },
      }),
    ).rejects.toThrow(/public IP/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('blocks a literal private IP even when no resolver policy is supplied', async () => {
    const fetchImpl = vi.fn();

    await expect(
      testGatewayProviderConnection({
        ...baseInput,
        endpointConfig: {
          mode: 'exact-url' as const,
          endpointUrls: { 'chat-completions': 'http://169.254.169.254/latest' },
        },
        fetchImpl,
      }),
    ).rejects.toThrow(/public IP/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('calls a public endpoint with manual redirects when DNS answers are public', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const result = await testGatewayProviderConnection({
      ...baseInput,
      fetchImpl,
      baseUrlPolicy: { resolveHostname: async () => ['203.0.113.10'] },
    });

    expect(result.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
  });

  it('probes the System One endpoint for a custom systemone driver', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const result = await testGatewayProviderConnection({
      providerId: 'my-decisions',
      driverId: 'systemone',
      endpointConfig: {
        mode: 'exact-url',
        endpointUrls: { decisions: 'https://decisions.example/v1/systemone' },
      },
      authScheme: { kind: 'bearer' },
      apiKey: 'test-key',
      model: 'my-decisions/glide',
      fetchImpl,
      baseUrlPolicy: { resolveHostname: async () => ['203.0.113.10'] },
    });

    expect(result.ok).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe('https://decisions.example/v1/systemone');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: 'glide',
      questions: { ok: { type: 'noul' } },
    });
  });
});
