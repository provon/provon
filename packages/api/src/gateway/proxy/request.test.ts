import { describe, expect, it, vi } from 'vitest';
import { handleGatewayRequest } from './request.js';
import type { HandleGatewayRequestInput } from './dependencies.js';
function input(): HandleGatewayRequestInput {
  return {
    opts: {
      resolveRequestContext: async () => ({
        organizationId: 'org',
        projectId: 'project',
        actor: { type: 'system' },
      }),
      upstreamResolver: () => null,
      listModels: () => ({ object: 'list', data: [] }),
    },
    executor: { execute: vi.fn() } as never,
    now: () => 1000,
    generateRequestId: () => 'request-test',
    maxBodyBytes: 100,
    maxJsonBodyBytes: 100,
    gatewayRequestTimeoutMs: 60000,
    runBackgroundTask: () => undefined,
    path: '/chat/completions',
    request: new Request('https://gateway.test/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        model: 'test',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    }),
  };
}
describe('handleGatewayRequest', () => {
  it('waits for the same completion transaction when cancellation races stream completion', async () => {
    const requestInput = input();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const completed = vi.fn(async () => {
      await gate;
    });
    requestInput.opts.createPlugins = () => [
      {
        id: 'test.finish',
        category: 'system',
        version: 1,
        priority: 2000,
        phases: {
          preflight: () => ({
            kind: 'respond',
            response: new Response(
              new ReadableStream({
                start(c) {
                  c.close();
                },
              }),
            ),
          }),
          request_complete: completed,
        },
      },
    ];
    const response = await handleGatewayRequest(requestInput);
    const reading = response.text();
    await vi.waitFor(() => expect(completed).toHaveBeenCalledOnce());
    release();
    await reading;
    expect(completed).toHaveBeenCalledOnce();
  });
  it.each([200, 400, 404, 429, 502])(
    'completes a normal lifecycle once after consuming status %s response',
    async (status) => {
      const requestInput = input();
      const completed = vi.fn();
      requestInput.opts.createPlugins = () => [
        {
          id: 'test.lifecycle',
          category: 'system',
          version: 1,
          priority: 2000,
          phases: {
            preflight: () => ({ kind: 'respond', response: new Response('result', { status }) }),
            request_complete: (ctx) => {
              completed(ctx.completion);
            },
          },
        },
      ];
      const response = await handleGatewayRequest(requestInput);
      expect(completed).not.toHaveBeenCalled();
      await response.text();
      expect(completed).toHaveBeenCalledExactlyOnceWith('completed');
    },
  );
  it('waives a platform exception even if cleanup returns an error response', async () => {
    const requestInput = input();
    const completed = vi.fn();
    requestInput.opts.createPlugins = () => [
      {
        id: 'test.lifecycle',
        category: 'system',
        version: 1,
        priority: 2000,
        phases: {
          preflight: () => {
            throw new Error('platform unavailable');
          },
          request_complete: (ctx) => {
            completed(ctx.completion);
          },
        },
      },
    ];
    await expect(handleGatewayRequest(requestInput)).rejects.toThrow('platform unavailable');
    expect(completed).toHaveBeenCalledExactlyOnceWith('platform_error');
  });
  it('waives stream plugin/platform failures but counts a handled upstream broken stream', async () => {
    for (const origin of ['platform', 'upstream'] as const) {
      const requestInput = input();
      const completed = vi.fn();
      requestInput.opts.createPlugins = () => [
        {
          id: 'test.stream',
          category: 'system',
          version: 1,
          priority: 2000,
          phases: {
            preflight: (ctx) => {
              ctx.state.set('gateway.stream.failure_origin', origin);
              return {
                kind: 'respond',
                response: new Response(
                  new ReadableStream({
                    start(c) {
                      c.error(new Error('broken stream'));
                    },
                  }),
                ),
              };
            },
            request_complete: (ctx) => {
              completed(ctx.completion);
            },
          },
        },
      ];
      const response = await handleGatewayRequest(requestInput);
      await expect(response.text()).rejects.toThrow('broken stream');
      expect(completed).toHaveBeenCalledExactlyOnceWith(
        origin === 'platform' ? 'platform_error' : 'completed',
      );
    }
  });
  it('preserves the original error when settlement cleanup also fails', async () => {
    const requestInput = input();
    requestInput.opts.createPlugins = () => [
      {
        id: 'test.failure',
        category: 'system',
        version: 1,
        priority: 500,
        phases: {
          preflight: () => {
            throw new Error('original failure');
          },
          settle: () => {
            throw new Error('cleanup failure');
          },
        },
      },
    ];
    await expect(handleGatewayRequest(requestInput)).rejects.toThrow('original failure');
    expect(requestInput.executor.execute).not.toHaveBeenCalled();
  });
  it('settles a failed preflight without calling the executor', async () => {
    const requestInput = input();
    const settle = vi.fn();
    requestInput.opts.createPlugins = () => [
      {
        id: 'test.failure',
        category: 'system',
        version: 1,
        priority: 500,
        phases: {
          preflight: () => {
            throw new Error('preflight failed');
          },
          settle: () => {
            settle();
          },
        },
      },
    ];
    await expect(handleGatewayRequest(requestInput)).rejects.toThrow('preflight failed');
    expect(settle).toHaveBeenCalledTimes(1);
    expect(requestInput.executor.execute).not.toHaveBeenCalled();
  });
  it('executes once and preserves the client response through transformations', async () => {
    const requestInput = input();
    // An execution result produced by a plugin halts the remaining request stages.
    requestInput.opts.createPlugins = () => [
      {
        id: 'test.execution',
        category: 'execution',
        version: 1,
        priority: 2000,
        phases: {
          preflight: (ctx) => {
            ctx.execution = {
              response: new Response('upstream'),
              attempt: {} as never,
              upstreamUrl: 'https://upstream.test',
              responseShape: 'openai',
              attemptSpans: [],
            };
            return { kind: 'halt' };
          },
          response_transform: (ctx) => {
            ctx.response!.headers.set('x-extension', 'kept');
          },
        },
      },
    ];
    const response = await handleGatewayRequest(requestInput);
    expect(response.headers.get('x-extension')).toBe('kept');
    expect(await response.text()).toBe('upstream');
    expect(requestInput.executor.execute).not.toHaveBeenCalled();
  });
});
