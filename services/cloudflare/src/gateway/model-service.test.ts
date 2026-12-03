import { GatewayInvokeError } from '@provon/api/gateway/invoke-error';
import { describe, expect, it, vi } from 'vitest';

import { CloudflareGatewayRuntimeClient } from '../platform/gateway-client.js';
import { backgroundTaskDispatcher, handleGatewayRuntimeRequest } from './model-service.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const runtimeMocks = vi.hoisted(() => ({
  getGatewayRuntime: vi.fn(),
}));

vi.mock('./composition.js', () => runtimeMocks);

describe('CloudflareGatewayRuntimeClient', () => {
  it('invokes the Gateway service binding with system-owned project context', async () => {
    const fetch = vi.fn(async (request: Request) => {
      expect(await request.json()).toMatchObject({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'hello' }],
      });
      return Response.json({
        content: 'world',
        modelName: 'gpt-4o-mini',
        requestId: 'request_1',
        raw: '{}',
      });
    });
    const invoker = new CloudflareGatewayRuntimeClient({ fetch });

    await expect(
      invoker.chat({
        requestContext: {
          organizationId: TEST_ORGANIZATION_ID,
          projectId: TEST_PROJECT_ID,
          actor: { type: 'system' },
        },
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    ).resolves.toMatchObject({ content: 'world', requestId: 'request_1' });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('preserves Gateway invocation errors returned by the service binding', async () => {
    const invoker = new CloudflareGatewayRuntimeClient({
      fetch: vi.fn(async () =>
        Response.json(
          {
            error: 'UPSTREAM_NOT_CONFIGURED',
            message: 'no upstream configured',
          },
          { status: 404 },
        ),
      ),
    });

    await expect(
      invoker.chat({
        requestContext: {
          organizationId: TEST_ORGANIZATION_ID,
          projectId: TEST_PROJECT_ID,
          actor: { type: 'system' },
        },
        model: 'auto',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    ).rejects.toMatchObject({
      name: 'GatewayInvokeError',
      code: 'UPSTREAM_NOT_CONFIGURED',
      message: 'no upstream configured',
      status: 404,
    });
  });

  it('propagates abort state through the service-binding request', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = vi.fn(async (request: Request) => {
      expect(request.signal.aborted).toBe(true);
      throw request.signal.reason;
    });
    const invoker = new CloudflareGatewayRuntimeClient({ fetch });

    await expect(
      invoker.chat({
        requestContext: {
          organizationId: TEST_ORGANIZATION_ID,
          projectId: TEST_PROJECT_ID,
          actor: { type: 'system' },
        },
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'hello' }],
        signal: controller.signal,
      }),
    ).rejects.toBeDefined();
  });

  it('streams Gateway execution responses and preserves the request id', async () => {
    const fetch = vi.fn(async () => {
      return new Response('streamed', {
        status: 201,
        headers: {
          'content-type': 'text/plain',
          'x-provon-gateway-request-id': 'req_stream',
        },
      });
    });
    const client = new CloudflareGatewayRuntimeClient({ fetch });

    const result = await client.execute({
      requestContext: {
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
        actor: { type: 'system' },
      },
      body: { model: 'gpt-4o-mini', messages: [] },
    });

    expect(result.requestId).toBe('req_stream');
    expect(result.response.status).toBe(201);
    expect(await result.response.text()).toBe('streamed');
  });

  it('uses the Gateway runtime service for usage state', async () => {
    const fetch = vi.fn(async (request: Request) => {
      expect(new URL(request.url).pathname).toBe('/_internal/gateway/usage-state');
      expect(await request.json()).toEqual({
        op: 'listPolicyUsage',
        input: { policies: [], nowMs: 100 },
      });
      return Response.json([]);
    });
    const client = new CloudflareGatewayRuntimeClient({ fetch });

    await expect(client.listPolicyUsage({ policies: [], nowMs: 100 })).resolves.toEqual([]);
  });

  it('routes internal model calls through the same Gateway model client as user traffic', async () => {
    const chat = vi.fn(async (input) => {
      expect(input).toMatchObject({
        requestContext: {
          organizationId: TEST_ORGANIZATION_ID,
          projectId: TEST_PROJECT_ID,
          actor: { type: 'system' },
        },
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'hello' }],
      });
      return {
        content: 'full pipeline',
        modelName: 'gpt-4o-mini',
        requestId: 'req_1',
        raw: '{}',
      };
    });
    runtimeMocks.getGatewayRuntime.mockResolvedValue({
      createRequestScope: vi.fn(() => ({ modelInvoker: { chat } })),
    });

    const response = await handleGatewayRuntimeRequest(
      new Request('https://internal/_internal/gateway/models/chat', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: TEST_ORGANIZATION_ID,
          projectId: TEST_PROJECT_ID,
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hello' }],
        }),
      }),
      {} as never,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(200);
    expect(chat).toHaveBeenCalledOnce();
    await expect(response.json()).resolves.toMatchObject({ content: 'full pipeline' });
  });

  it('serializes Gateway invocation errors for service-binding callers', async () => {
    runtimeMocks.getGatewayRuntime.mockResolvedValue({
      createRequestScope: vi.fn(() => ({
        modelInvoker: {
          chat: vi.fn(async () => {
            throw new GatewayInvokeError('UPSTREAM_NOT_CONFIGURED', 'no upstream configured', 404);
          }),
        },
      })),
    });

    const response = await handleGatewayRuntimeRequest(
      new Request('https://internal/_internal/gateway/models/chat', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: TEST_ORGANIZATION_ID,
          projectId: TEST_PROJECT_ID,
          model: 'auto',
          messages: [{ role: 'user', content: 'hello' }],
        }),
      }),
      {} as never,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: 'UPSTREAM_NOT_CONFIGURED',
      message: 'no upstream configured',
    });
  });

  it('serves execution requests from the Gateway runtime entrypoint', async () => {
    const execute = vi.fn(async () => ({
      requestId: 'req_execute',
      response: new Response('gateway response', { status: 202 }),
    }));
    runtimeMocks.getGatewayRuntime.mockResolvedValue({
      createRequestScope: vi.fn(() => ({ executionClient: { execute } })),
    });

    const executionResponse = await handleGatewayRuntimeRequest(
      new Request('https://internal/_internal/gateway/execute', {
        method: 'POST',
        body: JSON.stringify({
          requestContext: {
            organizationId: TEST_ORGANIZATION_ID,
            projectId: TEST_PROJECT_ID,
            actor: { type: 'system' },
          },
          body: { model: 'gpt-4o-mini', messages: [] },
        }),
      }),
      {} as never,
      {} as ExecutionContext,
    );
    expect(executionResponse.status).toBe(202);
    expect(executionResponse.headers.get('x-provon-gateway-request-id')).toBe('req_execute');
    expect(await executionResponse.text()).toBe('gateway response');
  });

  it('serves usage state from the Gateway runtime entrypoint', async () => {
    const listPolicyUsage = vi.fn(async () => []);
    runtimeMocks.getGatewayRuntime.mockResolvedValue({
      gatewayUsageLimitStore: { listPolicyUsage },
    });

    const response = await handleGatewayRuntimeRequest(
      new Request('https://internal/_internal/gateway/usage-state', {
        method: 'POST',
        body: JSON.stringify({
          op: 'listPolicyUsage',
          input: { policies: [], nowMs: 100 },
        }),
      }),
      {} as never,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(200);
    expect(listPolicyUsage).toHaveBeenCalledWith({ policies: [], nowMs: 100 });
    await expect(response.json()).resolves.toEqual([]);
  });

  it('dispatches background tasks only to the current execution context', () => {
    const firstWaitUntil = vi.fn();
    const secondWaitUntil = vi.fn();
    const firstTask = Promise.resolve();
    const secondTask = Promise.resolve();

    backgroundTaskDispatcher({ waitUntil: firstWaitUntil })(firstTask);
    backgroundTaskDispatcher({ waitUntil: secondWaitUntil })(secondTask);

    expect(firstWaitUntil).toHaveBeenCalledOnce();
    expect(firstWaitUntil.mock.calls[0]?.[0]).toBe(firstTask);
    expect(secondWaitUntil).toHaveBeenCalledOnce();
    expect(secondWaitUntil.mock.calls[0]?.[0]).toBe(secondTask);
  });
});
