import { describe, expect, it } from 'vitest';
import { GatewayPipeline, type GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { createGatewayExactResponseCachePlugin } from './exact-response-cache.js';

function context(name: string): GatewayPipelineContext {
  return {
    requestId: name,
    startedAtMs: 0,
    state: new Map(),
    path: '/chat/completions',
    request: new Request('https://gateway.test/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }),
    requestBodyText: JSON.stringify({ model: name }),
    parsedRequest: {
      body: {},
      metadata: { stream: false },
    } as GatewayPipelineContext['parsedRequest'],
    requestContext: { organizationId: 'cache-test', projectId: name, actor: { type: 'system' } },
    attempts: [
      {
        index: 0,
        provider: 'openai',
        authType: 'byok',
        path: '/chat/completions',
        requestedModel: name,
        gatewayModel: name,
        upstreamModel: name,
        priority: 0,
        source: name,
        circuitKey: name,
        upstream: {
          provider: 'openai',
          authType: 'byok',
          apiKey: 'test',
          baseUrl: 'https://api.openai.test/v1',
        },
      },
    ],
  };
}
function plugin(maxBodyBytes = 512 * 1024) {
  return createGatewayExactResponseCachePlugin(
    { now: () => 1000 } as GatewayServiceRequestInput,
    'provon.cache.exact',
    { id: 'provon.cache.exact', enabled: true, config: { ttlMs: 60_000, maxBodyBytes } },
  );
}

describe('exact response cache delivery', () => {
  it('returns before EOF and only caches a fully consumed response', async () => {
    const cache = plugin();
    const ctx = context('streaming-cache-miss');
    await new GatewayPipeline({ plugins: [cache] }).runPhase(ctx, 'upstream_select');
    let source!: ReadableStreamDefaultController<Uint8Array>;
    ctx.response = new Response(
      new ReadableStream({
        start(controller) {
          source = controller;
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
    await cache.phases.response_transform!(ctx);
    const reader = ctx.response.body!.getReader();
    source.enqueue(new TextEncoder().encode('first'));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('first');
    const beforeEof = context('streaming-cache-miss');
    await new GatewayPipeline({ plugins: [cache] }).runPhase(beforeEof, 'upstream_select');
    expect(beforeEof.response).toBeUndefined();
    source.close();
    expect((await reader.read()).done).toBe(true);
    const hit = context('streaming-cache-miss');
    await new GatewayPipeline({ plugins: [cache] }).runPhase(hit, 'upstream_select');
    expect(hit.response?.headers.get('x-provon-cache')).toBe('hit');
    expect(await hit.response?.text()).toBe('first');
  });

  it('forwards an oversized response without blocking or caching it', async () => {
    const cache = plugin(8);
    const ctx = context('oversized-cache-miss');
    await new GatewayPipeline({ plugins: [cache] }).runPhase(ctx, 'upstream_select');
    ctx.response = new Response('x'.repeat(100), {
      headers: { 'content-type': 'application/json' },
    });
    await cache.phases.response_transform!(ctx);
    expect(await ctx.response.text()).toBe('x'.repeat(100));
    const hit = context('oversized-cache-miss');
    await new GatewayPipeline({ plugins: [cache] }).runPhase(hit, 'upstream_select');
    expect(hit.response).toBeUndefined();
  });

  it('cancels the original source and never caches a partial response', async () => {
    const cache = plugin();
    const ctx = context('cancelled-cache-miss');
    await new GatewayPipeline({ plugins: [cache] }).runPhase(ctx, 'upstream_select');
    let cancelled = false;
    ctx.response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('partial'));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
    await cache.phases.response_transform!(ctx);
    const reader = ctx.response.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(cancelled).toBe(true);
    const hit = context('cancelled-cache-miss');
    await new GatewayPipeline({ plugins: [cache] }).runPhase(hit, 'upstream_select');
    expect(hit.response).toBeUndefined();
  });

  it('evicts payloads by the total byte budget even below the entry count limit', async () => {
    const cache = plugin();
    const payload = 'x'.repeat(512 * 1024);
    for (let index = 0; index < 33; index++) {
      const ctx = context(`byte-budget-${index}`);
      await new GatewayPipeline({ plugins: [cache] }).runPhase(ctx, 'upstream_select');
      ctx.response = new Response(payload, { headers: { 'content-type': 'application/json' } });
      await cache.phases.response_transform!(ctx);
      await ctx.response.text();
    }
    const oldest = context('byte-budget-0');
    await new GatewayPipeline({ plugins: [cache] }).runPhase(oldest, 'upstream_select');
    expect(oldest.response).toBeUndefined();
    const newest = context('byte-budget-32');
    await new GatewayPipeline({ plugins: [cache] }).runPhase(newest, 'upstream_select');
    expect(newest.response?.headers.get('x-provon-cache')).toBe('hit');
    await newest.response?.text();
  });
});
