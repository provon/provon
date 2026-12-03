import { describe, expect, it, vi } from 'vitest';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import { assembleProtectedSegment } from '@provon/gateway/request/protected-response';
import { GatewayPipeline, type GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { createGatewayExactResponseCachePlugin } from '@provon/api/gateway/plugins/exact-response-cache';
import type { GatewayServiceRequestInput } from '@provon/api/gateway/proxy/service-dependencies';

// These regressions run in workerd, rather than relying on Node's stream semantics.
describe('gateway stream resource bounds', () => {
  it('forwards a cache overflow intact and without waiting for a clone cancellation', async () => {
    const plugin = createGatewayExactResponseCachePlugin(
      { now: Date.now } as GatewayServiceRequestInput,
      'provon.cache.exact',
      {
        id: 'provon.cache.exact',
        enabled: true,
        config: { maxBodyBytes: 8 },
      },
    );
    const pipeline = new GatewayPipeline({ plugins: [plugin] });
    const ctx: GatewayPipelineContext = {
      requestId: 'worker-cache',
      startedAtMs: Date.now(),
      state: new Map(),
      path: '/chat/completions',
      request: new Request('https://gateway.test/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
      requestBodyText: '{}',
      parsedRequest: {
        body: {},
        metadata: { stream: false },
      } as GatewayPipelineContext['parsedRequest'],
      requestContext: {
        organizationId: 'worker-org',
        projectId: 'worker-project',
        actor: { type: 'system' },
      },
      attempts: [
        {
          index: 0,
          priority: 0,
          source: 'worker',
          circuitKey: 'worker',
          provider: 'openai',
          authType: 'byok',
          path: '/chat/completions',
          requestedModel: 'worker',
          gatewayModel: 'worker',
          upstreamModel: 'worker',
          upstream: { provider: 'openai', authType: 'byok', apiKey: 'test' },
        },
      ],
    };
    await pipeline.runPhase(ctx, 'upstream_select');
    ctx.response = new Response('x'.repeat(100), {
      headers: { 'content-type': 'application/json' },
    });
    await pipeline.runPhase(ctx, 'response_transform');
    expect(await ctx.response.text()).toBe('x'.repeat(100));
  });

  it('caps an audit tee branch without waiting for client delivery', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('oversized'));
        c.close();
      },
    });
    const [observed, client] = body.tee();
    const result = await assembleProtectedSegment({
      body: observed,
      endpoint: 'chat-completions',
      isEventStream: false,
      now: Date.now,
      maxBytes: 1,
      maxMs: 1000,
    });
    expect(result.status).toBe('too_large');
    expect(observed.locked).toBe(false);
    expect(await new Response(client).text()).toBe('oversized');
  });

  it('cancels a stalled error body within its bound in workerd', async () => {
    const cancel = vi.fn();
    const gateway = new GatewayAttemptExecutor({
      streamIdleTimeoutMs: 20,
      fetchImpl: async () =>
        new Response(new ReadableStream<Uint8Array>({ cancel }), { status: 503 }),
    });
    const result = await gateway.execute({
      attempts: [
        {
          index: 0,
          priority: 0,
          source: 'worker',
          circuitKey: 'worker',
          provider: 'openai',
          authType: 'byok',
          path: '/chat/completions',
          requestedModel: 'worker',
          gatewayModel: 'worker',
          upstreamModel: 'worker',
          upstream: {
            provider: 'openai',
            authType: 'byok',
            apiKey: 'test',
            baseUrl: 'https://api.openai.com/v1',
          },
        },
      ],
      request: new Request('https://gateway.test/v1/chat/completions'),
      requestBodyText: '{}',
      method: 'POST',
      bodyAllowed: true,
      requestId: 'worker-request',
      organizationId: 'worker-org',
      projectId: 'worker-project',
      traceId: '0'.repeat(32),
      parentSpanId: '0'.repeat(16),
    });
    expect(result.response.status).toBe(502);
    await result.response.text();
    expect(cancel).toHaveBeenCalledOnce();
  });
});
