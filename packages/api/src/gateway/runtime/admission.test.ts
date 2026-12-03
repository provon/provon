import { describe, expect, it, vi } from 'vitest';
import { parseGatewayRequest, type GatewayParsedRequest } from '@provon/gateway/request/parse';
import {
  GatewayUsageLimitStore,
  GatewayUsageDecision,
  GatewayUsagePolicy,
  GatewayUsageReservation,
} from '@provon/gateway/usage/limits';
import type { RequestContext } from '@provon/auth/request-context';
import {
  reserveGatewayUsageAdmission,
  settleOrCancelGatewayUsageReservations,
} from './admission.js';

describe('gateway usage admission', () => {
  it('allows requests without active snapshot policies without querying D1', async () => {
    const store = usageStore({
      listActivePolicies: vi.fn(async () => []),
    });
    const bodyText = gatewayBodyText();
    let nowMs = 1_000;

    await expect(
      reserveGatewayUsageAdmission({
        store,
        policies: [],
        requestContext: requestContext(),
        requestId: 'gw_req_1',
        requestBodyText: bodyText,
        parsedRequest: parsedGatewayRequest(bodyText),
        nowMs,
      }),
    ).resolves.toMatchObject({ ok: true, usedUsageLimits: false });

    nowMs = 1_050;
    await reserveGatewayUsageAdmission({
      store,
      policies: [],
      requestContext: requestContext(),
      requestId: 'gw_req_2',
      requestBodyText: bodyText,
      parsedRequest: parsedGatewayRequest(bodyText),
      nowMs,
    });
    expect(store.listActivePolicies).not.toHaveBeenCalled();

    nowMs = 1_101;
    await reserveGatewayUsageAdmission({
      store,
      policies: [],
      requestContext: requestContext(),
      requestId: 'gw_req_3',
      requestBodyText: bodyText,
      parsedRequest: parsedGatewayRequest(bodyText),
      nowMs,
    });
    expect(store.listActivePolicies).not.toHaveBeenCalled();
  });

  it('returns reservations and usage events when policies are active', async () => {
    const reservation = usageReservation();
    const store = usageStore({
      listActivePolicies: vi.fn(async () => [usagePolicy('pol_requests', 'requests')]),
      reserve: vi.fn(async () => ({
        ok: true as const,
        reservations: [reservation],
        decisions: [usageDecision('pol_requests', 'requests')],
      })),
    });
    const bodyText = gatewayBodyText();
    const loadPricingModels = vi.fn(async () => []);

    const result = await reserveGatewayUsageAdmission({
      store,
      policies: [usagePolicy('pol_requests', 'requests')],
      requestContext: requestContext(),
      requestId: 'gw_req_usage',
      requestBodyText: bodyText,
      parsedRequest: parsedGatewayRequest(bodyText),
      loadPricingModels,
      nowMs: 1_000,
    });

    expect(result).toMatchObject({
      ok: true,
      reservations: [reservation],
      usedUsageLimits: true,
      budgetHeadroom: 82,
    });
    if (result.ok) {
      expect(result.events).toEqual([
        expect.objectContaining({
          type: 'gateway.usage.threshold_crossed',
          requestId: 'gw_req_usage',
          policyId: 'pol_requests',
        }),
      ]);
    }
    expect(store.reserve).toHaveBeenCalledOnce();
    expect(loadPricingModels).not.toHaveBeenCalled();
  });

  it('loads pricing only for cost policies', async () => {
    const policy = usagePolicy('pol_cost', 'cost_usd');
    const store = usageStore({
      reserve: vi.fn(async () => ({
        ok: true as const,
        reservations: [],
        decisions: [],
      })),
    });
    const loadPricingModels = vi.fn(async () => []);
    const bodyText = gatewayBodyText();

    await reserveGatewayUsageAdmission({
      store,
      policies: [policy],
      requestContext: requestContext(),
      requestId: 'gw_req_cost',
      requestBodyText: bodyText,
      parsedRequest: parsedGatewayRequest(bodyText),
      loadPricingModels,
      nowMs: 1_000,
    });

    expect(loadPricingModels).toHaveBeenCalledOnce();
  });

  it('cancels reservations instead of settling failed responses', async () => {
    const reservation = usageReservation();
    const store = usageStore();

    await settleOrCancelGatewayUsageReservations({
      store,
      reservations: [reservation],
      actuals: { requests: 1 },
      status: 500,
      nowMs: 2_000,
    });

    expect(store.cancel).toHaveBeenCalledWith({
      reservations: [reservation],
      reason: 'gateway_response_500',
      nowMs: 2_000,
    });
    expect(store.settle).not.toHaveBeenCalled();
  });

  it('settles actual upstream usage even when an output guardrail rejected with 409', async () => {
    const reservation = usageReservation();
    const store = usageStore();

    await settleOrCancelGatewayUsageReservations({
      store,
      reservations: [reservation],
      actuals: { requests: 1, tokens: 30, cost_usd: 0.0012 },
      status: 409,
      nowMs: 2_000,
    });

    expect(store.settle).toHaveBeenCalledWith({
      reservations: [reservation],
      actuals: { requests: 1, tokens: 30, cost_usd: 0.0012 },
      status: 409,
      nowMs: 2_000,
    });
    expect(store.cancel).not.toHaveBeenCalled();
  });

  it('cancels when a 409 final response carried no upstream usage', async () => {
    const reservation = usageReservation();
    const store = usageStore();

    await settleOrCancelGatewayUsageReservations({
      store,
      reservations: [reservation],
      actuals: { requests: 1 },
      status: 409,
      nowMs: 2_000,
    });

    expect(store.cancel).toHaveBeenCalledWith({
      reservations: [reservation],
      reason: 'gateway_response_409',
      nowMs: 2_000,
    });
    expect(store.settle).not.toHaveBeenCalled();
  });
});

function usageStore(overrides: Partial<GatewayUsageLimitStore> = {}): GatewayUsageLimitStore {
  return {
    listPolicies: vi.fn(async () => []),
    createPolicy: vi.fn(async () => usagePolicy('pol_new', 'requests')),
    updatePolicy: vi.fn(async () => usagePolicy('pol_updated', 'requests')),
    deletePolicy: vi.fn(async () => undefined),
    listActivePolicies: vi.fn(async () => []),
    listPolicyUsage: vi.fn(async () => []),
    reserve: vi.fn(async () => ({
      ok: true as const,
      reservations: [],
      decisions: [],
    })),
    settle: vi.fn(async () => undefined),
    cancel: vi.fn(async () => undefined),
    releaseStaleReservations: vi.fn(async () => ({ cancelled: 0, releasedValue: 0 })),
    ...overrides,
  };
}

function requestContext(): RequestContext {
  return {
    organizationId: 'local',
    projectId: 'local',
    actor: {
      type: 'api_key',
      apiKeyId: 'key_default',
      apiKeyCapabilities: ['gateway:invoke'],
      apiKeyScope: {
        type: 'project',
        orgId: 'local',
        projectId: 'local',
      },
    },
  };
}

function gatewayBodyText(): string {
  return JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }] });
}

function parsedGatewayRequest(bodyText: string): GatewayParsedRequest {
  return parseGatewayRequest({
    bodyText,
    path: '/chat/completions',
    requestUrl: 'https://gateway.test/gateway/v1/chat/completions',
  });
}

function usagePolicy(id: string, metric: GatewayUsagePolicy['metric']): GatewayUsagePolicy {
  return {
    id,
    organizationId: 'local',
    projectId: 'local',
    apiKeyId: null,
    scopeType: 'project',
    scopeId: 'local',
    model: null,
    metric,
    mode: metric === 'requests' ? 'rate_limit' : 'budget',
    limitValue: 100,
    windowPolicy: 'minute',
    customWindowSeconds: null,
    timezone: 'UTC',
    enabled: true,
    action: 'block',
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
  };
}

function usageDecision(
  policyId: string,
  metric: GatewayUsageDecision['metric'],
): GatewayUsageDecision {
  return {
    policyId,
    metric,
    mode: metric === 'requests' ? 'rate_limit' : 'budget',
    limitValue: 100,
    reservedValue: 12,
    windowStart: 0,
    windowEnd: 60_000,
    usedValue: 6,
    reservedValueAfter: 18,
    remainingValue: 82,
  };
}

function usageReservation(): GatewayUsageReservation {
  return {
    id: 'gwres_1',
    runtimeStateKey: 'gateway-usage:local',
    requestId: 'gw_req_usage',
    policyId: 'pol_requests',
    windowStart: 0,
    metric: 'requests',
    reservedValue: 1,
    actualValue: null,
    status: 'reserved',
    provider: 'openai',
    model: 'gpt-4o-mini',
    cancelReason: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    settledAt: null,
    cancelledAt: null,
  };
}
