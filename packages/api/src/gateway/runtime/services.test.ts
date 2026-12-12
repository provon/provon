import { describe, expect, it, vi } from 'vitest';
import { PermissiveGatewayModelUsageHook } from '@provon/gateway/usage/usage-hook';
import { createGatewayRuntimeServices } from './services.js';

describe('createGatewayRuntimeServices', () => {
  it('keeps internal BYOK inference outside platform Tokens and Gateway Event holds', async () => {
    const usageHook = new PermissiveGatewayModelUsageHook();
    const reserve = vi.spyOn(usageHook, 'reserveModelCredits');
    const runtime = createGatewayRuntimeServices({
      metaDb: {} as never,
      observability: {},
      management: { gatewayModelUsageHook: usageHook },
      adapters: {
        createGatewayUpstreamResolver: () => () => ({
          provider: 'openai',
          authType: 'byok',
          apiKey: 'sk-test',
          baseUrl: 'https://upstream.test/v1',
        }),
      },
      gatewayFetchImpl: async () =>
        Response.json({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      runBackgroundTask: (task) => {
        void task;
      },
    });
    if (!runtime) throw new Error('runtime unavailable');
    expect(runtime.routes.modelCreditReservationDeps?.usageHook).toBe(usageHook);

    const result = await runtime.executionClient.execute({
      requestContext: { organizationId: 'o', projectId: 'p', actor: { type: 'system' } },
      body: { model: 'gpt-4.1', messages: [] },
    });
    expect(result.response.status).toBe(200);
    await result.response.text();
    expect(reserve).not.toHaveBeenCalled();
  });

  it('records service-owned internal traces when customer project capture is off', async () => {
    const writes = vi.fn(async () => undefined);
    const backgroundTasks: Promise<void>[] = [];
    const runtime = createGatewayRuntimeServices({
      metaDb: {} as never,
      observability: {},
      management: {
        gatewayProjectRuntimeResolver: async () => ({
          organizationId: 'o',
          projectId: 'p',
          enabled: true,
          config: { providers: [], observability: { traceCapture: { mode: 'off' } } },
          observability: { traceCapture: { mode: 'off' } },
          plugins: [],
          targets: [],
          usagePolicies: [],
          updatedAt: null,
        }),
      },
      adapters: {
        createGatewayUpstreamResolver: () => () => ({
          provider: 'openai',
          authType: 'byok',
          apiKey: 'sk-test',
          baseUrl: 'https://upstream.test/v1',
        }),
      },
      gatewayTelemetrySink: { write: writes },
      gatewayFetchImpl: async () =>
        Response.json({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      runBackgroundTask: (task) => {
        backgroundTasks.push(task);
      },
    });
    if (!runtime) throw new Error('runtime unavailable');
    const result = await runtime.executionClient.execute({
      requestContext: { organizationId: 'o', projectId: 'p', actor: { type: 'system' } },
      body: { model: 'gpt-4.1', messages: [] },
    });
    await result.response.text();
    await Promise.all(backgroundTasks);
    expect(writes).toHaveBeenCalledOnce();
    expect(writes).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'internal', organizationId: 'o' }),
    );
  });

  it('does not persist a trace for an internal model review without a parent trace', async () => {
    const writes = vi.fn(async () => undefined);
    const backgroundTasks: Promise<void>[] = [];
    const runtime = createGatewayRuntimeServices({
      metaDb: {} as never,
      observability: {},
      management: {
        gatewayProjectRuntimeResolver: async () => ({
          organizationId: 'o',
          projectId: 'p',
          enabled: true,
          config: { providers: [], observability: { traceCapture: { mode: 'all' } } },
          observability: { traceCapture: { mode: 'all' } },
          plugins: [],
          targets: [],
          usagePolicies: [],
          updatedAt: null,
        }),
      },
      adapters: {
        createGatewayUpstreamResolver: () => () => ({
          provider: 'openai',
          authType: 'byok',
          apiKey: 'sk-test',
          baseUrl: 'https://upstream.test/v1',
        }),
      },
      gatewayTelemetrySink: { write: writes },
      gatewayFetchImpl: async () =>
        Response.json({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      runBackgroundTask: (task) => {
        backgroundTasks.push(task);
      },
    });
    if (!runtime) throw new Error('runtime unavailable');
    await runtime.modelInvoker.chat({
      requestContext: { organizationId: 'o', projectId: 'p', actor: { type: 'system' } },
      model: 'gpt-4.1',
      messages: [{ role: 'user', content: 'hi' }],
    });
    await Promise.all(backgroundTasks);
    expect(writes).not.toHaveBeenCalled();
  });

  it('returns the model answer when trace span collection fails instead of hanging', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const backgroundTasks: Promise<void>[] = [];
    const runtime = createGatewayRuntimeServices({
      metaDb: {} as never,
      observability: {},
      management: {
        gatewayProjectRuntimeResolver: async () => ({
          organizationId: 'o',
          projectId: 'p',
          enabled: true,
          config: { providers: [], observability: { traceCapture: { mode: 'all' } } },
          observability: { traceCapture: { mode: 'all' } },
          plugins: [],
          targets: [],
          usagePolicies: [],
          updatedAt: null,
        }),
        // The pricing read inside span collection rejects (store degraded).
        modelPricingStore: {
          list: vi.fn(async () => {
            throw new Error('pricing db unavailable');
          }),
        } as never,
      },
      adapters: {
        createGatewayUpstreamResolver: () => () => ({
          provider: 'openai',
          authType: 'byok',
          apiKey: 'sk-test',
          baseUrl: 'https://upstream.test/v1',
        }),
      },
      gatewayFetchImpl: async () =>
        Response.json({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      runBackgroundTask: (task) => {
        backgroundTasks.push(task);
      },
    });
    if (!runtime) throw new Error('runtime unavailable');
    // The trace context routes the call through span collection; a rejection
    // there must settle traceSpans to [] rather than pend forever.
    const result = await runtime.modelInvoker.chat({
      requestContext: { organizationId: 'o', projectId: 'p', actor: { type: 'system' } },
      model: 'gpt-4.1',
      messages: [{ role: 'user', content: 'hi' }],
      trace: { traceId: 'a'.repeat(32), parentSpanId: 'b'.repeat(16), purpose: 'guardrail' },
    });
    expect(result.content).toBe('ok');
    expect(result.traceSpans).toBeUndefined();
    await Promise.allSettled(backgroundTasks);
    errorSpy.mockRestore();
  });

  it('forwards the gateway base URL policy onto the service routes', () => {
    const baseUrlPolicy = { resolveHostname: async () => ['203.0.113.10'] };
    const runtime = createGatewayRuntimeServices({
      metaDb: {} as never,
      observability: {},
      management: {},
      adapters: { createGatewayUpstreamResolver: () => () => null },
      gatewayBaseUrlPolicy: baseUrlPolicy,
    });

    expect(runtime?.routes.baseUrlPolicy).toBe(baseUrlPolicy);
  });
});
