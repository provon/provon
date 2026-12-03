import { describe, expect, it, vi } from 'vitest';
import { createGatewayProxyRoutes } from './routes.js';
import type { GatewayProxyRoutesOptions } from './dependencies.js';
import { readGatewayRequestBody } from '../plugins/request-body.js';

function options(overrides: Partial<GatewayProxyRoutesOptions> = {}): GatewayProxyRoutesOptions {
  return {
    resolveRequestContext: async () => ({
      organizationId: 'test-org',
      projectId: 'test-project',
      actor: { type: 'system' },
    }),
    upstreamResolver: () => null,
    listModels: () => ({ object: 'list', data: [] }),
    ...overrides,
  };
}
describe('createGatewayProxyRoutes', () => {
  it('authenticates before loading project or running plugins', async () => {
    const projectRuntimeResolver = vi.fn();
    const createPlugins = vi.fn();
    const app = createGatewayProxyRoutes(
      options({
        resolveRequestContext: async () => new Response('denied', { status: 401 }),
        projectRuntimeResolver,
        createPlugins,
      }),
    );
    expect((await app.request('/v1/chat/completions', { method: 'POST', body: '{}' })).status).toBe(
      401,
    );
    expect(projectRuntimeResolver).not.toHaveBeenCalled();
    expect(createPlugins).not.toHaveBeenCalled();
  });
  it('preserves model extension fields and mounts only the configured endpoints', async () => {
    const app = createGatewayProxyRoutes(
      options({
        endpoints: [{ path: '/models', method: 'GET' }],
        listModels: () => ({
          object: 'list',
          data: [
            { id: 'provon/test', object: 'model', created: 0, owned_by: 'provon', inputCap: 10 },
          ],
        }),
      }),
    );
    expect(await (await app.request('/v1/models')).json()).toMatchObject({
      data: [{ inputCap: 10 }],
    });
    expect((await app.request('/v1/responses', { method: 'POST' })).status).toBe(404);
  });
  it('reuses a body read during authentication and runs response stages on preflight rejection', async () => {
    const settle = vi.fn();
    const app = createGatewayProxyRoutes(
      options({
        resolveRequestContext: async (ctx) => {
          await readGatewayRequestBody(ctx, 100);
          return { organizationId: 'org', projectId: 'project', actor: { type: 'system' } };
        },
        createPlugins: () => [
          {
            id: 'test.reject',
            version: 1,
            priority: 500,
            category: 'system',
            phases: {
              preflight: (ctx) => {
                expect(ctx.requestBodyText).toBe('{"model":"test"}');
                return { kind: 'respond', response: new Response('no', { status: 400 }) };
              },
              settle: () => {
                settle();
              },
            },
          },
        ],
      }),
    );
    const response = await app.request('/v1/chat/completions', {
      method: 'POST',
      body: '{"model":"test"}',
    });
    expect(response.status).toBe(400);
    expect(settle).toHaveBeenCalledTimes(1);
  });
  it('routes decision requests through the System One translator', async () => {
    let upstreamUrl = '';
    let upstreamBody = '';
    let upstreamAuthorization = '';
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      upstreamUrl = String(url);
      upstreamBody = decodeBody(init?.body);
      upstreamAuthorization = new Headers(init?.headers).get('authorization') ?? '';
      return Response.json({
        model: 'glide',
        answers: { ok: { type: 'noul', noul: 0.93 } },
        usage: { input_tokens: 12, output_tokens: 0 },
      });
    });
    const app = createGatewayProxyRoutes(
      options({
        upstreamResolver: () => ({ provider: 'fastino', authType: 'byok', apiKey: 'test-key' }),
        executorOptions: { fetchImpl },
      }),
    );

    const response = await app.request('/v1/decisions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'fastino/glide',
        state: 'A production release raised signup errors to 12%.',
        questions: {
          rollback: {
            type: 'noul',
            instructions: 'Should we roll back?',
          },
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(upstreamUrl).toBe('https://api.fastino.ai/v1/systemone');
    expect(upstreamAuthorization).toBe('Bearer test-key');
    expect(JSON.parse(upstreamBody)).toMatchObject({
      model: 'fastino/glide',
      state: 'A production release raised signup errors to 12%.',
      questions: { rollback: { type: 'noul', instructions: 'Should we roll back?' } },
    });
    expect(await response.json()).toMatchObject({
      model: 'glide',
      answers: { ok: { type: 'noul', noul: 0.93 } },
    });
  });
});

function decodeBody(body: BodyInit | null | undefined): string {
  if (typeof body === 'string') return body;
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
  return String(body ?? '');
}
