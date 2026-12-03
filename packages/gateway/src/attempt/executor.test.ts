import { describe, expect, it, vi } from 'vitest';
import { GatewayAttemptExecutor } from './executor.js';
import type {
  GatewayAttemptPipelineContext,
  GatewayPlugin,
  GatewayStreamChunkContext,
} from '../request/pipeline.js';
import type { GatewayAttempt } from './types.js';
import type {
  GatewayTargetAttemptDecision,
  GatewayTargetStateSnapshot,
  GatewayTargetStateStore,
} from '../routing/target-state.js';

describe('GatewayAttemptExecutor', () => {
  it('times out a stalled error body before selecting the fallback', async () => {
    const cancel = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      if (fetchImpl.mock.calls.length === 1)
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"error":'));
            },
            cancel,
          }),
          { status: 503 },
        );
      return Response.json({ choices: [] });
    });
    const gateway = new GatewayAttemptExecutor({ fetchImpl });
    const result = await gateway.execute(
      input({
        attempts: [attempt(0, { timeoutMs: 20 }), attempt(1)],
        deadlineMs: Date.now() + 1000,
      }),
    );
    expect(result.response.status).toBe(200);
    await result.response.text();
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.attemptSpans[0]?.attributes['http.response.status_code']).toBe(502);
  });

  it('bounds stalled error-body reads even without an overall request deadline', async () => {
    const cancel = vi.fn();
    const gateway = new GatewayAttemptExecutor({
      streamIdleTimeoutMs: 20,
      fetchImpl: async () =>
        new Response(new ReadableStream<Uint8Array>({ cancel }), { status: 503 }),
    });
    const result = await gateway.execute(input({ attempts: [attempt(0)] }));
    expect(result.response.status).toBe(502);
    await result.response.text();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('stops a stalled error body on client disconnect without retrying or falling back', async () => {
    const client = new AbortController();
    const cancel = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"error":'));
            },
            cancel,
          }),
          { status: 503 },
        ),
    );
    const gateway = new GatewayAttemptExecutor({ fetchImpl });
    const operation = gateway.execute(
      input({
        attempts: [attempt(0, { timeoutMs: 1000 }), attempt(1)],
        clientSignal: client.signal,
      }),
    );
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    client.abort();
    const result = await operation;
    expect(result.response.status).toBe(499);
    await result.response.text();
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('classifies stream hook errors as platform failures and read errors as upstream failures', async () => {
    for (const origin of ['platform', 'upstream'] as const) {
      const state = new Map<string, unknown>();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (origin === 'upstream') controller.error(new Error('upstream read failed'));
          else {
            controller.enqueue(new TextEncoder().encode('data: first\n\n'));
            controller.close();
          }
        },
      });
      const result = await executor(
        async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
      ).execute(
        input({
          attempts: [attempt(0)],
          pipelineContext: { state } as never,
          attemptPlugins: [
            {
              id: 'test.stream',
              category: 'system',
              version: 1,
              priority: 1,
              phases: {
                stream_chunk: () => {
                  if (origin === 'platform') throw new Error('plugin failed');
                },
              },
            },
          ],
        }),
      );
      await expect(result.response.text()).rejects.toThrow();
      expect(state.get('gateway.stream.failure_origin')).toBe(origin);
    }
  });
  it('dispatches only after pre-execution checks and before provider I/O', async () => {
    const steps: string[] = [];
    const fetchImpl = vi.fn(async () => {
      steps.push('fetch');
      return new Response('{}');
    });
    const plugin: GatewayPlugin = {
      id: 'test.dispatch',
      category: 'usage',
      version: 1,
      priority: 1,
      phases: {
        before_attempt: () => {
          steps.push('prepare');
        },
        upstream_dispatch: () => {
          steps.push('dispatch');
        },
      },
    };
    await executor(fetchImpl).execute(input({ attempts: [attempt(0)], attemptPlugins: [plugin] }));
    expect(steps).toEqual(['prepare', 'dispatch', 'fetch']);
    steps.length = 0;
    fetchImpl.mockClear();
    await executor(fetchImpl).execute(
      input({
        attempts: [attempt(0)],
        attemptPlugins: [
          {
            ...plugin,
            phases: {
              ...plugin.phases,
              before_attempt: () => ({
                kind: 'respond',
                response: new Response(null, { status: 403 }),
              }),
            },
          },
        ],
      }),
    );
    expect(steps).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('never invokes a provider or retries when dispatch billing fails', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const dispatch = vi.fn(async () => {
      throw new Error('ledger unavailable');
    });
    await expect(
      executor(fetchImpl).execute(
        input({
          attempts: [
            attempt(0, { retryPolicy: { enabled: true, maxRetries: 2, networkErrors: true } }),
          ],
          attemptPlugins: [
            {
              id: 'test.dispatch',
              category: 'usage',
              version: 1,
              priority: 1,
              phases: { upstream_dispatch: dispatch },
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: 'GATEWAY_DISPATCH_FAILED', status: 503 });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('runs stream_end once with a failure marker when an upstream SSE stream breaks', async () => {
    let reads = 0;
    const ended: boolean[] = [];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (reads++ === 0) controller.enqueue(new TextEncoder().encode('data: first\n\n'));
        else controller.error(new Error('stream failed'));
      },
    });
    const result = await executor(
      async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    ).execute(
      input({
        attempts: [attempt(0)],
        attemptPlugins: [
          {
            id: 'test.stream-end',
            category: 'usage',
            version: 1,
            priority: 1,
            phases: {
              stream_end: (raw) => {
                const ctx = raw as GatewayStreamChunkContext;
                ended.push(Boolean(ctx.attemptState.get('gateway.stream.failed')));
              },
            },
          },
        ],
      }),
    );
    await expect(result.response.text()).rejects.toThrow('stream failed');
    expect(ended).toEqual([true]);
  });

  it('caps each retry delay by the remaining request deadline', async () => {
    let now = 1_000;
    const sleeps: number[] = [];
    const fetchImpl = vi.fn(async () => {
      if (fetchImpl.mock.calls.length === 1) {
        now = 1_040;
        return new Response(JSON.stringify({ error: { message: 'retry me' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ id: 'resp_ok', choices: [], usage: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const gatewayExecutor = new GatewayAttemptExecutor({
      fetchImpl,
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });

    const result = await gatewayExecutor.execute(
      input({
        attempts: [
          attempt(0, {
            retryPolicy: {
              enabled: true,
              maxRetries: 1,
              baseDelayMs: 20,
              maxDelayMs: 20,
              followRetryAfter: false,
            },
          }),
        ],
        deadlineMs: 1_100,
      }),
    );

    expect(result.response.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([20]);
  });

  it('stops retrying once the request deadline has passed', async () => {
    let now = 1_000;
    const fetchImpl = vi.fn(async () => {
      now = 1_200;
      throw new Error('socket hang up');
    });
    const gatewayExecutor = new GatewayAttemptExecutor({
      fetchImpl,
      now: () => now,
      sleep: async () => undefined,
    });

    const result = await gatewayExecutor.execute(
      input({
        attempts: [
          attempt(0, {
            retryPolicy: {
              enabled: true,
              maxRetries: 5,
              networkErrors: true,
              baseDelayMs: 1,
              maxDelayMs: 1,
            },
          }),
        ],
        deadlineMs: 1_100,
      }),
    );

    expect(result.response.status).toBe(502);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('lets a slow stream outlive the request deadline', async () => {
    const chunks = ['data: one\n\n', 'data: two\n\n'];
    const fetchImpl = vi.fn(
      async () =>
        new Response(streamOf(chunks), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    // The clock sits well past the deadline, yet the body must arrive whole: the
    // deadline governs response headers only.
    const gatewayExecutor = new GatewayAttemptExecutor({
      fetchImpl,
      now: () => 9_000,
      sleep: async () => undefined,
    });

    const result = await gatewayExecutor.execute(
      input({ attempts: [attempt(0)], deadlineMs: 1_100 }),
    );

    expect(result.response.status).toBe(200);
    await expect(result.response.text()).resolves.toBe(chunks.join(''));
  });

  it('aborts a stream that stalls past the idle timeout', async () => {
    const fetchImpl = vi.fn(
      async (_url: unknown, init?: RequestInit) =>
        new Response(streamStallingAfterFirstChunk(init?.signal ?? null), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    const gatewayExecutor = new GatewayAttemptExecutor({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => 1_000,
      sleep: async () => undefined,
      streamIdleTimeoutMs: 20,
    });

    const result = await gatewayExecutor.execute(input({ attempts: [attempt(0)] }));

    expect(result.response.status).toBe(200);
    await expect(result.response.text()).rejects.toThrowError(/idle/);
  });

  it('reports a client disconnect without blaming the upstream', async () => {
    const clientAbort = new AbortController();
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      clientAbort.abort();
      await Promise.resolve();
      (init?.signal as AbortSignal | undefined)?.throwIfAborted();
      return new Response('{}', { status: 200 });
    });
    const recordedOutcomes: unknown[] = [];
    const gatewayExecutor = new GatewayAttemptExecutor({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => 1_000,
      sleep: async () => undefined,
      targetStateStore: outcomeRecordingTargetStateStore(recordedOutcomes),
    });

    const result = await gatewayExecutor.execute(
      input({
        // Two attempts, so a disconnect wrongly treated as an upstream fault
        // would show up as a second call.
        attempts: [attempt(0, { targetId: 'target_1' }), attempt(1, { targetId: 'target_2' })],
        clientSignal: clientAbort.signal,
      }),
    );

    expect(result.response.status).toBe(499);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(recordedOutcomes).toEqual([]);
    expect(result.attemptSpans).toHaveLength(1);
    expect(result.attemptSpans[0]?.attributes['error.type']).toBe(
      'provon.gateway_client_disconnected',
    );
  });

  it('runs before_attempt and after_attempt for every fallback attempt', async () => {
    const statuses = [500, 200];
    const fetchImpl = vi.fn(async () => {
      const status = statuses.shift() ?? 200;
      return new Response(JSON.stringify({ id: `resp_${status}`, choices: [], usage: {} }), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    });
    const calls: string[] = [];
    const plugin: GatewayPlugin = {
      id: 'test.attempt-observer',
      category: 'observability',
      version: 1,
      priority: 1,
      phases: {
        before_attempt: (ctx) => {
          calls.push(`before:${(ctx as GatewayAttemptPipelineContext).attempt.index}`);
        },
        after_attempt: (ctx) => {
          const attemptCtx = ctx as GatewayAttemptPipelineContext;
          calls.push(`after:${attemptCtx.attempt.index}:${attemptCtx.outcome?.status}`);
        },
      },
    };

    const result = await executor(fetchImpl).execute(
      input({ attempts: [attempt(0), attempt(1)], attemptPlugins: [plugin] }),
    );

    expect(result.attempt.index).toBe(1);
    expect(calls).toEqual(['before:0', 'after:0:500', 'before:1', 'after:1:200']);
  });

  it('allows before_attempt plugins to skip only the current attempt', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: 'resp_ok', choices: [], usage: {} }), {
          headers: { 'content-type': 'application/json' },
        }),
    );
    const calls: string[] = [];
    const plugin: GatewayPlugin = {
      id: 'test.skip-first',
      category: 'routing',
      version: 1,
      priority: 1,
      phases: {
        before_attempt: (ctx) => {
          const attemptCtx = ctx as GatewayAttemptPipelineContext;
          calls.push(`before:${attemptCtx.attempt.index}`);
          if (attemptCtx.attempt.index === 0) {
            return { kind: 'skip_attempt', reason: 'first attempt disabled for test' };
          }
        },
        after_attempt: (ctx) => {
          const attemptCtx = ctx as GatewayAttemptPipelineContext;
          calls.push(`after:${attemptCtx.attempt.index}:${attemptCtx.outcome?.status}`);
        },
      },
    };

    const result = await executor(fetchImpl).execute(
      input({ attempts: [attempt(0), attempt(1)], attemptPlugins: [plugin] }),
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.attempt.index).toBe(1);
    expect(calls).toEqual(['before:0', 'after:0:503', 'before:1', 'after:1:200']);
  });

  it('runs stream hooks around streamed response chunks', async () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const fetchImpl = vi.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: one\n\n'));
          controller.enqueue(encoder.encode('data: two\n\n'));
          controller.close();
        },
      });
      return new Response(body, {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const calls: string[] = [];
    const plugin: GatewayPlugin = {
      id: 'test.stream-observer',
      category: 'observability',
      version: 1,
      priority: 1,
      phases: {
        stream_start: () => {
          calls.push('stream_start');
        },
        stream_chunk: (ctx) => {
          const streamCtx = ctx as GatewayStreamChunkContext;
          calls.push(`stream_chunk:${streamCtx.chunkIndex}`);
          return {
            kind: 'replace_stream_chunk',
            chunk: encoder.encode(decoder.decode(streamCtx.rawChunk).toUpperCase()),
          };
        },
        stream_end: () => {
          calls.push('stream_end');
        },
      },
    };

    const result = await executor(fetchImpl).execute(
      input({
        attempts: [attempt(0)],
        requestBodyText: JSON.stringify({ model: 'gpt-4o', messages: [], stream: true }),
        attemptPlugins: [plugin],
      }),
    );

    await expect(result.response.text()).resolves.toBe('DATA: ONE\n\nDATA: TWO\n\n');
    expect(calls).toEqual(['stream_start', 'stream_chunk:0', 'stream_chunk:1', 'stream_end']);
  });

  it('rejects redirects from custom providers to private network targets', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data' },
        }),
    );
    const baseAttempt = attempt(0, {
      provider: 'openai-compatible',
      baseUrl: 'https://models.example/v1',
    });
    const gatewayExecutor = new GatewayAttemptExecutor({
      fetchImpl,
      baseUrlPolicy: {
        resolveHostname: async () => ['8.8.8.8'],
      },
      now: monotonicNow(1_000),
      sleep: async () => undefined,
    });

    const result = await gatewayExecutor.execute(
      input({
        attempts: [
          {
            ...baseAttempt,
            source: 'gpt-4o/openai-compatible/byok/0',
            provider: 'openai-compatible',
            circuitKey: 'byok:openai-compatible:test:0',
          },
        ],
      }),
    );

    expect(result.response.status).toBe(502);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://models.example/v1/chat/completions',
      expect.objectContaining({ redirect: 'manual' }),
    );
  });

  it('blocks a redirect hostname that resolves to a private address without fetching the hop', async () => {
    const resolveHostname = vi.fn(async (hostname: string) =>
      hostname === 'models.example' ? ['203.0.113.10'] : ['10.0.0.5'],
    );
    const fetchImpl = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://internal.example/private' },
        }),
    );
    const baseAttempt = attempt(0, {
      provider: 'openai-compatible',
      baseUrl: 'https://models.example/v1',
    });
    const gatewayExecutor = new GatewayAttemptExecutor({
      fetchImpl,
      baseUrlPolicy: { resolveHostname },
      now: monotonicNow(1_000),
      sleep: async () => undefined,
    });

    const result = await gatewayExecutor.execute(
      input({
        attempts: [
          {
            ...baseAttempt,
            source: 'gpt-4o/openai-compatible/byok/0',
            provider: 'openai-compatible',
            circuitKey: 'byok:openai-compatible:test:0',
          },
        ],
      }),
    );

    expect(result.response.status).toBe(502);
    // The first hop is allowed; the private second hop must be rejected by the
    // resolver before any second dispatch, so fetch never reaches internal.example.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(resolveHostname).toHaveBeenCalledWith('models.example');
    expect(resolveHostname).toHaveBeenCalledWith('internal.example');
  });

  it('returns a configuration error for an unregistered provider', async () => {
    const fetchImpl = vi.fn();
    const gatewayExecutor = executor(fetchImpl);
    const baseAttempt = attempt(0);
    const result = await gatewayExecutor.execute(
      input({
        attempts: [
          {
            ...baseAttempt,
            provider: 'custom-provider',
            upstream: {
              ...baseAttempt.upstream,
              provider: 'custom-provider',
              baseUrl: 'https://custom-provider.test/v1',
            },
          },
        ],
      }),
    );

    expect(result.response.status).toBe(500);
    await expect(result.response.json()).resolves.toMatchObject({
      error: { code: 'GATEWAY_PROVIDER_DRIVER_NOT_REGISTERED' },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('records target runtime outcomes through the background task runner', async () => {
    const outcomeGate: { release?: () => void } = {};
    let outcomeSettled = false;
    const backgroundTasks: Promise<void>[] = [];
    const targetStateStore: GatewayTargetStateStore = {
      shouldAttempt: vi.fn(
        async (): Promise<GatewayTargetAttemptDecision> => ({
          allowed: true,
          availability: 'available',
          reason: null,
          unavailableUntilMs: null,
          snapshot: null,
        }),
      ),
      recordAttemptStart: vi.fn(async () => targetSnapshot()),
      recordAttemptOutcome: vi.fn(
        () =>
          new Promise<GatewayTargetStateSnapshot | null>((resolve) => {
            outcomeGate.release = () => {
              outcomeSettled = true;
              resolve(targetSnapshot());
            };
          }),
      ),
      clear: vi.fn(async () => undefined),
    };
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: 'resp_ok', choices: [], usage: {} }), {
          headers: { 'content-type': 'application/json' },
        }),
    );
    const gatewayExecutor = new GatewayAttemptExecutor({
      fetchImpl,
      targetStateStore,
      now: monotonicNow(1_000),
      sleep: async () => undefined,
    });

    const result = await gatewayExecutor.execute(
      input({
        attempts: [
          attempt(0, {
            targetId: 'target_1',
            target: {
              id: 'target_1',
              displayName: 'Target 1',
              provider: 'openai',
              enabled: true,
              priority: 0,
              updatedAt: 900,
            },
            credential: {
              id: 'cred_1',
              fingerprint: 'fp_1',
              enabled: true,
              priority: 0,
              updatedAt: 900,
            },
          }),
        ],
        runBackgroundTask: (task) => {
          backgroundTasks.push(task);
        },
      }),
    );

    expect(result.response.status).toBe(200);
    expect(backgroundTasks).toHaveLength(1);
    expect(targetStateStore.recordAttemptOutcome).toHaveBeenCalledOnce();
    expect(outcomeSettled).toBe(false);

    outcomeGate.release?.();
    await Promise.all(backgroundTasks);
    expect(outcomeSettled).toBe(true);
  });

  it('returns a client error without calling upstream for unsupported Responses bridge state', async () => {
    const fetchImpl = vi.fn(async () => Response.json({}));
    const bridgedAttempt: GatewayAttempt = {
      ...attempt(0),
      provider: 'internal-kimi',
      path: '/responses',
      upstream: {
        provider: 'internal-kimi',
        driverId: 'openai-compatible',
        apiKey: 'sk-test',
        authType: 'byok',
        endpointConfig: {
          mode: 'base-url',
          baseUrl: 'https://models.example/v1',
          enabledEndpoints: ['chat-completions'],
          endpointBridges: { responses: 'chat-completions' },
        },
      },
    };
    const requestBodyText = JSON.stringify({
      model: 'internal-kimi/kimi-2.7-code',
      input: 'Continue',
      previous_response_id: 'resp_previous',
    });

    const result = await executor(fetchImpl).execute(
      input({ attempts: [bridgedAttempt], requestBodyText }),
    );

    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toMatchObject({
      error: {
        code: 'GATEWAY_RESPONSES_BRIDGE_UNSUPPORTED',
      },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('strips framing headers fetch already decoded when forwarding the upstream body', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('{"ok":true}', {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'content-encoding': 'gzip',
            'content-length': '999',
          },
        }),
    );

    const result = await executor(fetchImpl).execute(input({ attempts: [attempt(0)] }));

    // fetch decompressed the body, so those headers describe bytes the caller
    // never receives.
    expect(result.response.headers.get('content-encoding')).toBeNull();
    expect(result.response.headers.get('content-length')).toBeNull();
    await expect(result.response.json()).resolves.toEqual({ ok: true });
  });

  it('keeps an encoding the gateway cannot decode', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('raw', {
          status: 200,
          headers: { 'content-type': 'application/octet-stream', 'content-encoding': 'zstd' },
        }),
    );

    const result = await executor(fetchImpl).execute(input({ attempts: [attempt(0)] }));

    // Not decoded by fetch: the body really is still zstd and the header is true.
    expect(result.response.headers.get('content-encoding')).toBe('zstd');
  });
});

describe('GatewayAttemptExecutor attempt spans', () => {
  it('records target and credential snapshots on attempt spans', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: 'chatcmpl_1', choices: [], usage: {} }), {
          headers: { 'content-type': 'application/json' },
        }),
    );

    const result = await executor(fetchImpl).execute(
      input({
        attempts: [
          attempt(0, {
            targetId: 'target_1',
            target: {
              id: 'target_1',
              displayName: 'Primary OpenAI',
              provider: 'openai',
              enabled: true,
              priority: 0,
              updatedAt: 1,
            },
            credential: {
              id: 'credential_1',
              fingerprint: 'gwcred123',
              enabled: true,
              priority: 0,
              updatedAt: 1,
            },
          }),
        ],
      }),
    );

    expect(result.attemptSpans[0]?.attributes).toMatchObject({
      'gateway.target.id': 'target_1',
      'gateway.target.name': 'Primary OpenAI',
      'gateway.credential.id': 'credential_1',
      'gateway.credential.fingerprint': 'gwcred123',
      'http.request.body.size': expect.any(Number),
      'server.address': 'api-0.openai.test',
      'server.port': 443,
    });
  });
});

function executor(fetchImpl: typeof fetch): GatewayAttemptExecutor {
  return new GatewayAttemptExecutor({
    fetchImpl,
    now: monotonicNow(1_000),
    sleep: async () => undefined,
  });
}

function input(overrides: {
  attempts: GatewayAttempt[];
  pipelineContext?: Parameters<GatewayAttemptExecutor['execute']>[0]['pipelineContext'];
  requestBodyText?: string;
  attemptPlugins?: readonly GatewayPlugin[];
  deadlineMs?: number;
  clientSignal?: AbortSignal;
  runBackgroundTask?: (task: Promise<void>) => void;
}): Parameters<GatewayAttemptExecutor['execute']>[0] {
  return {
    attempts: overrides.attempts,
    request: new Request('https://gateway.test/gateway/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: overrides.requestBodyText ?? JSON.stringify({ model: 'gpt-4o', messages: [] }),
    }),
    requestBodyText: overrides.requestBodyText ?? JSON.stringify({ model: 'gpt-4o', messages: [] }),
    method: 'POST',
    bodyAllowed: true,
    requestId: 'req_1',
    organizationId: 'org_1',
    projectId: 'project_1',
    traceId: 'trace_1',
    parentSpanId: 'parent_1',
    pipelineContext: overrides.pipelineContext,
    attemptPlugins: overrides.attemptPlugins,
    ...(overrides.deadlineMs !== undefined ? { deadlineMs: overrides.deadlineMs } : {}),
    ...(overrides.clientSignal ? { clientSignal: overrides.clientSignal } : {}),
    ...(overrides.runBackgroundTask ? { runBackgroundTask: overrides.runBackgroundTask } : {}),
  };
}

function streamOf(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

/** Emits one chunk and then never another, standing in for a hung upstream. */
function streamStallingAfterFirstChunk(signal: AbortSignal | null): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: one\n\n'));
      signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    },
  });
}

function outcomeRecordingTargetStateStore(recorded: unknown[]): GatewayTargetStateStore {
  return {
    shouldAttempt: async () => ({
      allowed: true,
      availability: 'available',
      reason: null,
      unavailableUntilMs: null,
      snapshot: null,
    }),
    recordAttemptStart: async () => targetSnapshot(),
    recordAttemptOutcome: async (outcome) => {
      recorded.push(outcome);
      return targetSnapshot();
    },
    clear: async () => undefined,
  };
}

function attempt(
  index: number,
  overrides: Partial<GatewayAttempt['upstream']> = {},
): GatewayAttempt {
  return {
    index,
    source: `gpt-4o/openai/byok/${index}`,
    authType: 'byok',
    provider: 'openai',
    upstream: {
      provider: 'openai',
      apiKey: 'sk-test',
      authType: 'byok',
      baseUrl: `https://api-${index}.openai.test/v1`,
      ...overrides,
    },
    requestedModel: 'gpt-4o',
    gatewayModel: 'gpt-4o',
    upstreamModel: 'gpt-4o',
    path: '/chat/completions',
    priority: index,
    circuitKey: `byok:openai:test:${index}`,
  };
}

function monotonicNow(start: number): () => number {
  let value = start;
  return () => {
    value += 10;
    return value;
  };
}

function targetSnapshot(): GatewayTargetStateSnapshot {
  return {
    organizationId: 'org_1',
    projectId: 'project_1',
    provider: 'openai',
    targetId: 'target_1',
    credentialId: 'cred_1',
    targetUpdatedAt: 900,
    credentialUpdatedAt: 900,
    availability: 'available',
    reason: null,
    unavailableUntilMs: null,
    consecutiveFailures: 0,
    lastStatus: 200,
    lastErrorType: null,
    lastFailureAtMs: null,
    lastSuccessAtMs: 1_000,
    inFlight: 0,
    latencyEwmaMs: 10,
    ttftEwmaMs: null,
    successEwma: 1,
    healthStatus: 'healthy',
    lastHealthCheckAtMs: 1_000,
    cooldownUntilMs: null,
    updatedAtMs: 1_000,
  };
}
