import { describe, expect, it } from 'vitest';
import { GatewayPipeline, type GatewayPipelineContext, type GatewayPlugin } from './pipeline.js';

function context(): GatewayPipelineContext {
  return {
    request: new Request('https://gateway.test/v1/chat/completions'),
    path: '/chat/completions',
    requestId: 'req_test',
    startedAtMs: 1000,
    requestBodyText: '',
    attempts: [],
    state: new Map(),
  };
}

describe('GatewayPipeline', () => {
  it('updates bytes and invalidates parsing when a plugin replaces request text', async () => {
    const ctx = context();
    ctx.requestBodyBytes = new TextEncoder().encode('old');
    const text = '{"model":"updated"}';
    await new GatewayPipeline({
      plugins: [
        {
          id: 'replace',
          category: 'transform',
          version: 1,
          priority: 1,
          phases: { request_transform: () => ({ kind: 'replace_request', requestBodyText: text }) },
        },
      ],
      phases: ['request_transform'],
    }).run(ctx);
    expect(ctx.requestBodyText).toBe(text);
    expect(new TextDecoder().decode(ctx.requestBodyBytes)).toBe(text);
    expect(ctx.parsedRequest).toBeUndefined();
  });
  it('runs plugin handlers by phase and descending priority', async () => {
    const calls: string[] = [];
    const plugins: GatewayPlugin[] = [
      {
        id: 'low',
        category: 'system',
        version: 1,
        priority: 10,
        phases: {
          preflight: () => {
            calls.push('low');
          },
        },
      },
      {
        id: 'high',
        category: 'system',
        version: 1,
        priority: 100,
        phases: {
          preflight: () => {
            calls.push('high');
          },
        },
      },
      {
        id: 'route',
        category: 'routing',
        version: 1,
        priority: 1,
        phases: {
          route: () => {
            calls.push('route');
          },
        },
      },
    ];

    await new GatewayPipeline({ plugins }).run(context());

    expect(calls).toEqual(['high', 'low', 'route']);
  });

  it('halts when a plugin returns a terminal response', async () => {
    const calls: string[] = [];
    const ctx = await new GatewayPipeline({
      plugins: [
        {
          id: 'block',
          category: 'system',
          version: 1,
          priority: 100,
          phases: {
            preflight: () => {
              calls.push('block');
              return { kind: 'respond', response: new Response('blocked', { status: 429 }) };
            },
          },
        },
        {
          id: 'late',
          category: 'system',
          version: 1,
          priority: 1,
          phases: {
            preflight: () => {
              calls.push('late');
            },
          },
        },
      ],
    }).run(context());

    expect(calls).toEqual(['block']);
    expect(ctx.response?.status).toBe(429);
  });

  it('allows response-producing plugins to continue when halt is false', async () => {
    const calls: string[] = [];
    const ctx = await new GatewayPipeline({
      plugins: [
        {
          id: 'respond',
          category: 'transform',
          version: 1,
          priority: 100,
          phases: {
            response_transform: () => ({
              kind: 'respond',
              halt: false,
              response: new Response('ok', { status: 200 }),
            }),
          },
        },
        {
          id: 'log',
          category: 'observability',
          version: 1,
          priority: 1,
          phases: {
            log: () => {
              calls.push('log');
            },
          },
        },
      ],
    }).run(context());

    expect(ctx.response?.status).toBe(200);
    expect(calls).toEqual(['log']);
  });

  it('reuses phase indexing without reusing previous plugin handlers', async () => {
    const calls: string[] = [];
    const plugin = (label: string): GatewayPlugin => ({
      id: 'cached-shape',
      category: 'system',
      version: 1,
      priority: 10,
      phases: {
        preflight: () => {
          calls.push(label);
        },
      },
    });

    await new GatewayPipeline({ plugins: [plugin('first')], phases: ['preflight'] }).run(context());
    await new GatewayPipeline({ plugins: [plugin('second')], phases: ['preflight'] }).run(
      context(),
    );

    expect(calls).toEqual(['first', 'second']);
  });
});
