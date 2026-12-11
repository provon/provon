import { describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import {
  createModelCreditReservationPlugin,
  noHoldModelCreditReservationPricing,
} from './model-credit-reservation.js';

function context(overrides: Record<string, unknown> = {}): GatewayPipelineContext {
  return {
    requestId: 'req-test-1',
    state: new Map(),
    path: '/v1/chat/completions',
    request: new Request('https://gateway.test/v1/chat/completions', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem-1' },
      body: '{}',
    }),
    requestBodyText: '{}',
    attempts: [
      {
        provider: 'openai',
        requestedModel: 'provon/test-model',
        gatewayModel: 'provon/test-model',
      },
    ],
    requestContext: {
      organizationId: 'org_1',
      projectId: 'proj_1',
      actor: { type: 'api_key', apiKeyId: 'key_1' },
    },
    completion: 'completed',
    ...overrides,
  } as unknown as GatewayPipelineContext;
}

function spyHook() {
  return {
    getUsageStatus: vi.fn(async (organizationId: string) => ({ organizationId })),
    reserveModelCredits: vi.fn(async (input) => ({
      ok: true as const,
      disposition: 'new' as const,
      reservationId: 'res-1',
      holdNanos: input.maximumModelCostNanos,
    })),
    reserveRequestModelCredits: vi.fn(async () => ({ ok: true as const })),
    finishGatewayRequest: vi.fn(async () => {}),
    markModelCreditsStarted: vi.fn(async () => {}),
    settleModelCredits: vi.fn(async () => 0),
    markModelCreditsPending: vi.fn(async () => {}),
    cancelModelCreditsUnstarted: vi.fn(async () => {}),
    reconcileModelCreditsDue: vi.fn(async () => ({ expired: [] as string[] })),
  };
}

describe('createModelCreditReservationPlugin hold projection seam', () => {
  it('defaults to a zero hold and an empty opaque price version; it never hardcodes a community plan version', async () => {
    const usageHook = spyHook();
    const plugin = createModelCreditReservationPlugin({ usageHook, now: () => 1_000 });

    await plugin.phases.upstream_select!(context());

    expect(usageHook.reserveModelCredits).toHaveBeenCalledWith(
      expect.objectContaining({
        maximumModelCostNanos: 0,
        priceVersion: '',
        gatewayEvent: { sourceId: 'req-test-1' },
      }),
    );
    // A zero projection places no request-level hold, even for an official
    // reference: no pointless zero RPC, and the request never starts or settles.
    expect(usageHook.reserveRequestModelCredits).not.toHaveBeenCalled();
    expect(usageHook.markModelCreditsStarted).not.toHaveBeenCalled();
  });

  it('distinguishes a completed idempotency key from an in-flight one', async () => {
    const completedHook = spyHook();
    completedHook.reserveModelCredits.mockResolvedValueOnce({
      ok: true as const,
      disposition: 'completed' as const,
      reservationId: 'res-1',
      holdNanos: 0,
    });
    const completedPlugin = createModelCreditReservationPlugin({
      usageHook: completedHook,
      now: () => 1_000,
    });
    const completedContext = context();
    await completedPlugin.phases.upstream_select!(completedContext);
    expect(completedContext.response?.status).toBe(409);
    await expect(completedContext.response!.json()).resolves.toMatchObject({
      error: { code: 'IDEMPOTENCY_KEY_REPLAYED' },
    });

    const inFlightHook = spyHook();
    inFlightHook.reserveModelCredits.mockResolvedValueOnce({
      ok: true as const,
      disposition: 'in_progress' as const,
      reservationId: 'res-2',
      holdNanos: 0,
    });
    const inFlightPlugin = createModelCreditReservationPlugin({
      usageHook: inFlightHook,
      now: () => 1_000,
    });
    const inFlightContext = context();
    await inFlightPlugin.phases.upstream_select!(inFlightContext);
    expect(inFlightContext.response?.status).toBe(409);
    await expect(inFlightContext.response!.json()).resolves.toMatchObject({
      error: { code: 'REQUEST_IN_PROGRESS' },
    });
  });

  it('forwards the injected reserve projection and skips the request hold when the reserve already carries it', async () => {
    const usageHook = spyHook();
    const requestHoldModelCostNanos = vi.fn(() => ({ holdNanos: 7, rateSnapshot: null }));
    const plugin = createModelCreditReservationPlugin({
      usageHook,
      now: () => 1_000,
      pricing: {
        reserveHold: () => ({ maximumModelCostNanos: 42, priceVersion: 'catalog-2026-10' }),
        requestHoldModelCostNanos,
      },
    });

    const ctx = context();
    await plugin.phases.upstream_select!(ctx);
    await plugin.phases.before_attempt!(ctx);
    await plugin.phases.request_complete!(ctx);

    expect(usageHook.reserveModelCredits).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'provon/test-model',
        maximumModelCostNanos: 42,
        priceVersion: 'catalog-2026-10',
        gatewayEvent: { sourceId: 'req-test-1' },
      }),
    );
    // The inference hold was part of the initial reserve; the second phase must
    // neither recompute nor place a duplicate request-level hold.
    expect(requestHoldModelCostNanos).not.toHaveBeenCalled();
    expect(usageHook.reserveRequestModelCredits).not.toHaveBeenCalled();
    expect(usageHook.finishGatewayRequest).toHaveBeenCalledWith(
      expect.objectContaining({ reservationId: 'res-1', outcome: 'completed' }),
    );
  });

  it('adds the request-level hold once when the initial reserve was event-only and the projection bills inference', async () => {
    const usageHook = spyHook();
    const plugin = createModelCreditReservationPlugin({
      usageHook,
      now: () => 1_000,
      pricing: {
        reserveHold: () => ({ maximumModelCostNanos: 0, priceVersion: 'catalog-2026-10' }),
        requestHoldModelCostNanos: () => ({ holdNanos: 7, rateSnapshot: null }),
      },
    });

    const ctx = context();
    await plugin.phases.upstream_select!(ctx);
    await plugin.phases.before_attempt!(ctx);

    expect(usageHook.reserveRequestModelCredits).toHaveBeenCalledTimes(1);
    expect(usageHook.reserveRequestModelCredits).toHaveBeenCalledWith(
      expect.objectContaining({ maximumHoldNanos: 7, reservationId: 'res-1' }),
    );
  });

  it('on the eventless invoke path, reserves a billable model without a Gateway event and cancels it when unstarted', async () => {
    const usageHook = spyHook();
    const plugin = createModelCreditReservationPlugin({
      usageHook,
      now: () => 1_000,
      holdGatewayEvents: false,
      pricing: {
        reserveHold: () => ({ maximumModelCostNanos: 7, priceVersion: 'v' }),
        requestHoldModelCostNanos: () => ({ holdNanos: 7, rateSnapshot: null }),
      },
    });
    const ctx = context();
    await plugin.phases.upstream_select!(ctx);
    expect(usageHook.reserveModelCredits).toHaveBeenCalledOnce();
    expect(usageHook.reserveModelCredits).toHaveBeenCalledWith(
      expect.objectContaining({ maximumModelCostNanos: 7 }),
    );
    expect(usageHook.reserveModelCredits).toHaveBeenCalledWith(
      expect.not.objectContaining({ gatewayEvent: expect.anything() }),
    );
    await plugin.phases.request_complete!(ctx);
    expect(usageHook.finishGatewayRequest).not.toHaveBeenCalled();
    expect(usageHook.cancelModelCreditsUnstarted).toHaveBeenCalledOnce();
  });

  it('opens no reservation on the eventless invoke path when the projection bills nothing', async () => {
    const usageHook = spyHook();
    const plugin = createModelCreditReservationPlugin({
      usageHook,
      now: () => 1_000,
      holdGatewayEvents: false,
    });
    const ctx = context({
      attempts: [{ provider: 'openai', requestedModel: 'gpt-4.1', gatewayModel: 'gpt-4.1' }],
    });
    await plugin.phases.upstream_select!(ctx);
    await plugin.phases.before_attempt!(ctx);
    await plugin.phases.request_complete!(ctx);
    expect(usageHook.reserveModelCredits).not.toHaveBeenCalled();
    expect(usageHook.reserveRequestModelCredits).not.toHaveBeenCalled();
    expect(usageHook.finishGatewayRequest).not.toHaveBeenCalled();
    expect(usageHook.cancelModelCreditsUnstarted).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'never holds, starts or settles BYOK Tokens (external Events: %s)',
    async (holdGatewayEvents) => {
      const usageHook = spyHook();
      const plugin = createModelCreditReservationPlugin({
        usageHook,
        now: () => 1_000,
        holdGatewayEvents,
      });
      const attempt = {
        provider: 'openai',
        requestedModel: 'gpt-4.1',
        gatewayModel: 'gpt-4.1',
        runtimeUsage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      };
      const ctx = context({
        attempts: [attempt],
        attempt,
        upstreamResponse: Response.json({ usage: {} }),
        attemptIndex: 0,
      });
      await plugin.phases.upstream_select!(ctx);
      await plugin.phases.before_attempt!(ctx);
      await plugin.phases.upstream_dispatch!(ctx);
      await plugin.phases.after_attempt!(ctx);
      await plugin.phases.stream_end!(ctx);
      await plugin.phases.request_complete!(ctx);
      expect(usageHook.reserveModelCredits).toHaveBeenCalledTimes(holdGatewayEvents ? 1 : 0);
      expect(usageHook.reserveRequestModelCredits).not.toHaveBeenCalled();
      expect(usageHook.markModelCreditsStarted).not.toHaveBeenCalled();
      expect(usageHook.settleModelCredits).not.toHaveBeenCalled();
      expect(usageHook.markModelCreditsPending).not.toHaveBeenCalled();
      expect(usageHook.finishGatewayRequest).toHaveBeenCalledTimes(holdGatewayEvents ? 1 : 0);
    },
  );

  it('uses the resolved managed model identity even when the requested model is an alias', async () => {
    const usageHook = spyHook();
    const pricing = {
      reserveHold: () => ({ maximumModelCostNanos: 0, priceVersion: 'v' }),
      requestHoldModelCostNanos: vi.fn(() => ({ holdNanos: 7, rateSnapshot: null })),
    };
    const plugin = createModelCreditReservationPlugin({
      usageHook,
      pricing,
      now: () => 1_000,
      holdGatewayEvents: false,
    });
    const attempt = {
      provider: 'deepseek',
      requestedModel: 'alias',
      gatewayModel: 'provon/test-model',
      upstreamModel: 'deepseek-chat',
    };
    const ctx = context({ attempts: [attempt], attempt });
    await plugin.phases.before_attempt!(ctx);
    expect(usageHook.reserveModelCredits).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'provon/test-model',
        requestedModel: 'alias',
        resolvedModel: 'deepseek/deepseek-chat',
        maximumModelCostNanos: 7,
      }),
    );
    expect(usageHook.reserveModelCredits).toHaveBeenCalledWith(
      expect.not.objectContaining({ gatewayEvent: expect.anything() }),
    );
  });

  it('settles the actual fallback target without duplicating an existing provider prefix', async () => {
    const usageHook = spyHook();
    const plugin = createModelCreditReservationPlugin({
      usageHook,
      now: () => 1_000,
      pricing: {
        reserveHold: () => ({ maximumModelCostNanos: 7, priceVersion: 'v' }),
        requestHoldModelCostNanos: () => ({ holdNanos: 7, rateSnapshot: null }),
      },
    });
    const first = {
      provider: 'openai',
      requestedModel: 'auto',
      gatewayModel: 'provon/test-model',
      upstreamModel: 'first',
    };
    const fallback = {
      provider: 'deepseek',
      requestedModel: 'auto',
      gatewayModel: 'provon/test-model',
      upstreamModel: 'deepseek/deepseek-chat',
      runtimeUsage: { input: 10, cacheRead: 0, cacheWrite: 0, output: 2, reasoning: 0 },
    };
    const ctx = context({ attempts: [first, fallback], attempt: first, attemptIndex: 0 });
    await plugin.phases.upstream_select!(ctx);
    expect(usageHook.reserveModelCredits).toHaveBeenCalledWith(
      expect.objectContaining({ requestedModel: 'auto', resolvedModel: 'openai/first' }),
    );
    await plugin.phases.upstream_dispatch!(ctx);
    const fallbackCtx = {
      ...ctx,
      attempt: fallback,
      attemptIndex: 1,
      upstreamResponse: Response.json({}),
    };
    await plugin.phases.after_attempt!(fallbackCtx);
    expect(usageHook.settleModelCredits).toHaveBeenCalledWith(
      expect.objectContaining({
        resolvedModel: 'deepseek/deepseek-chat',
        usage: fallback.runtimeUsage,
      }),
    );
  });

  it('exposes the community zero-hold projection as a reusable default', () => {
    expect(
      noHoldModelCreditReservationPricing.reserveHold({ provider: 'openai', model: 'gpt-4.1' }),
    ).toEqual({
      maximumModelCostNanos: 0,
      priceVersion: '',
    });
    expect(
      noHoldModelCreditReservationPricing.requestHoldModelCostNanos({
        provider: 'openai',
        model: 'gpt-4.1',
      }),
    ).toEqual({ holdNanos: 0, rateSnapshot: null });
  });
});
