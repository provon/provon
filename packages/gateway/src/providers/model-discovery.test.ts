import { describe, expect, it, vi } from 'vitest';
import { discoverProviderModels } from './model-discovery.js';

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), { status: 200, ...init });
}

describe('discoverProviderModels', () => {
  it('lists OpenAI-style models with bearer auth and versioned base', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ data: [{ id: 'gpt-6.2-astra' }, { id: 'gpt-6.2-sol' }] }),
    );
    const result = await discoverProviderModels({
      provider: 'openai',
      driverId: 'openai',
      authScheme: { kind: 'bearer' },
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result.ok).toBe(true);
    expect(result.models).toEqual([{ id: 'gpt-6.2-astra' }, { id: 'gpt-6.2-sol' }]);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe('https://api.openai.com/v1/models');
    expect((init as RequestInit).headers).toBeInstanceOf(Headers);
    expect(new Headers(init!.headers as HeadersInit).get('authorization')).toBe('Bearer sk-test');
  });

  it('uses the manifest default base when none is supplied', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ data: [] }));
    await discoverProviderModels({
      provider: 'openrouter',
      driverId: 'openrouter',
      apiKey: 'k',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(String(fetchImpl.mock.calls[0]![0])).toBe('https://openrouter.ai/api/v1/models');
  });

  it('retries /v1/models once when a bare base returns 404', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response('nope', { status: 404 }))
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: 'm-1' }] }));
    const result = await discoverProviderModels({
      provider: 'openai-compatible',
      driverId: 'openai-compatible',
      authScheme: { kind: 'bearer' },
      baseUrl: 'https://gw.example.com',
      apiKey: 'k',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result.ok).toBe(true);
    expect(result.models).toEqual([{ id: 'm-1' }]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0]![0])).toBe('https://gw.example.com/models');
    expect(String(fetchImpl.mock.calls[1]![0])).toBe('https://gw.example.com/v1/models');
  });

  it('parses Anthropic models with x-api-key and version header', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }] }),
    );
    const result = await discoverProviderModels({
      provider: 'anthropic',
      driverId: 'anthropic',
      authScheme: { kind: 'anthropic' },
      apiKey: 'ant-key',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result.ok).toBe(true);
    expect(result.models).toEqual([{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }]);
    const headers = new Headers(
      (fetchImpl.mock.calls[0]![1] as RequestInit).headers as HeadersInit,
    );
    expect(headers.get('x-api-key')).toBe('ant-key');
    expect(headers.get('anthropic-version')).toBe('2023-06-01');
    expect(String(fetchImpl.mock.calls[0]![0])).toBe('https://api.anthropic.com/v1/models');
  });

  it('parses Gemini models and strips the models/ prefix', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ models: [{ name: 'models/gemini-4-argon', displayName: 'Gemini 4 Argon' }] }),
    );
    const result = await discoverProviderModels({
      provider: 'gemini',
      driverId: 'gemini',
      authScheme: { kind: 'header', name: 'x-goog-api-key' },
      apiKey: 'g-key',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result.ok).toBe(true);
    expect(result.models).toEqual([{ id: 'gemini-4-argon', label: 'Gemini 4 Argon' }]);
    const headers = new Headers(
      (fetchImpl.mock.calls[0]![1] as RequestInit).headers as HeadersInit,
    );
    expect(headers.get('x-goog-api-key')).toBe('g-key');
    expect(String(fetchImpl.mock.calls[0]![0])).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models',
    );
  });

  it('reports upstream auth failures without models', async () => {
    const fetchImpl = vi.fn(async () => new Response('unauthorized', { status: 401 }));
    const result = await discoverProviderModels({
      provider: 'openai',
      driverId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'bad',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    expect(result.models).toEqual([]);
    expect(result.error).toContain('unauthorized');
    expect(result.errorCategory).toBeTruthy();
  });

  it('normalizes invalid JSON as an error', async () => {
    const fetchImpl = vi.fn(async () => new Response('not json', { status: 200 }));
    const result = await discoverProviderModels({
      provider: 'openai',
      driverId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.errorCategory).toBe('invalid_response');
  });

  it('maps network rejection to a network error', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetch failed');
    });
    const result = await discoverProviderModels({
      provider: 'openai',
      driverId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.errorCategory).toBe('network_error');
  });
});
