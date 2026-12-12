import { describe, expect, it, vi } from 'vitest';
import { probeDecisionServerHealth } from './provider-health.js';

const publicPolicy = { resolveHostname: async () => ['8.8.8.8'] } as const;

describe('probeDecisionServerHealth', () => {
  it('parses decision-server /health fields and calls the health path', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            status: 'ok',
            model: 'decision-v1',
            modalities: ['text', 'image'],
            max_len: 8192,
            token_budget: 4096,
            max_batch: 16,
            batch_wait_ms: 5,
            queued: 0,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );

    const result = await probeDecisionServerHealth({
      providerId: 'systemone',
      baseUrl: 'http://decision.example.com:8018/',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      baseUrlPolicy: publicPolicy,
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.url).toBe('http://decision.example.com:8018/health');
    expect(result.health).toMatchObject({
      status: 'ok',
      model: 'decision-v1',
      modalities: ['text', 'image'],
      maxLen: 8192,
      maxBatch: 16,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ method: 'GET' });
  });

  it('reports a non-2xx response without throwing', async () => {
    const fetchImpl = vi.fn(async () => new Response('loading', { status: 503 }));
    const result = await probeDecisionServerHealth({
      providerId: 'systemone',
      baseUrl: 'http://decision.example.com:8018',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      baseUrlPolicy: publicPolicy,
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    expect(result.error).toContain('loading');
  });

  it('maps a network failure to network_error', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const result = await probeDecisionServerHealth({
      providerId: 'systemone',
      baseUrl: 'http://decision.example.com:8018',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      baseUrlPolicy: publicPolicy,
    });
    expect(result.ok).toBe(false);
    expect(result.errorCategory).toBe('network_error');
  });

  it('returns invalid_base_url when the outbound policy rejects the host', async () => {
    const fetchImpl = vi.fn();
    const result = await probeDecisionServerHealth({
      providerId: 'systemone',
      baseUrl: 'http://169.254.169.254',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.errorCategory).toBe('invalid_base_url');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('tolerates a non-JSON 200 body', async () => {
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    const result = await probeDecisionServerHealth({
      providerId: 'systemone',
      baseUrl: 'http://decision.example.com:8018',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      baseUrlPolicy: publicPolicy,
    });
    expect(result.ok).toBe(true);
    expect(result.health).toBeNull();
  });

  it('rejects an oversized 200 body instead of buffering it fully', async () => {
    const fetchImpl = vi.fn(async () => new Response('x'.repeat(1_200_000), { status: 200 }));
    const result = await probeDecisionServerHealth({
      providerId: 'systemone',
      baseUrl: 'http://decision.example.com:8018',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      baseUrlPolicy: publicPolicy,
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(200);
    expect(result.errorCategory).toBe('invalid_response');
    expect(result.error).toContain('exceeds');
    expect(result.health).toBeNull();
  });

  it('reports a body read failure as a network error rather than healthy empty', async () => {
    const erroringBody = new ReadableStream({
      start(controller) {
        controller.error(new TypeError('body reset'));
      },
    });
    const fetchImpl = vi.fn(async () => new Response(erroringBody, { status: 200 }));
    const result = await probeDecisionServerHealth({
      providerId: 'systemone',
      baseUrl: 'http://decision.example.com:8018',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      baseUrlPolicy: publicPolicy,
    });
    expect(result.ok).toBe(false);
    expect(result.errorCategory).toBe('network_error');
    expect(result.health).toBeNull();
  });
});
