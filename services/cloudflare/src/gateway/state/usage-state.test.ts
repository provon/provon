import { env } from 'cloudflare:workers';
import { evictDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type {
  GatewayUsagePolicy,
  GatewayUsageRuntimeStateRequest,
} from '@provon/gateway/usage/limits';

describe('Gateway usage Durable Object in workerd', () => {
  it('rolls back a rejected multi-policy reservation atomically', async () => {
    const namespace = env.PROVON_GATEWAY_USAGE_STATE;
    const stub = namespace.get(namespace.idFromName('org_1'));
    const allowed = policy('allowed', 10);
    const blocked = policy('blocked', 0);
    const nowMs = 65_000;

    const reservation = await stub.fetch(
      operationRequest({
        op: 'reserve',
        input: {
          requestId: 'request_1',
          policies: [allowed, blocked],
          estimates: { requests: 1 },
          provider: 'openai',
          model: 'gpt-4o',
          nowMs,
        },
      }),
    );
    expect(await reservation.json()).toMatchObject({
      ok: false,
      violation: { policyId: 'blocked' },
    });

    const usage = await stub.fetch(
      operationRequest({
        op: 'listPolicyUsage',
        input: { policies: [allowed, blocked], nowMs },
      }),
    );
    expect(await usage.json()).toEqual([
      expect.objectContaining({ policyId: 'allowed', reservedValue: 0, usedValue: 0 }),
      expect.objectContaining({ policyId: 'blocked', reservedValue: 0, usedValue: 0 }),
    ]);
  });

  it('recovers persisted reservations after Durable Object eviction', async () => {
    const namespace = env.PROVON_GATEWAY_USAGE_STATE;
    const stub = namespace.get(namespace.idFromName('org_evict'));
    const usagePolicy = policy('persisted', 10);
    const nowMs = 65_000;

    const reservation = await stub.fetch(
      operationRequest({
        op: 'reserve',
        input: {
          requestId: 'request_evict',
          policies: [usagePolicy],
          estimates: { requests: 1 },
          provider: 'openai',
          model: 'gpt-4o',
          nowMs,
        },
      }),
    );
    expect(await reservation.json()).toMatchObject({ ok: true });

    await evictDurableObject(stub);

    const usage = await stub.fetch(
      operationRequest({
        op: 'listPolicyUsage',
        input: { policies: [usagePolicy], nowMs },
      }),
    );
    expect(await usage.json()).toEqual([
      expect.objectContaining({ policyId: 'persisted', reservedValue: 1, usedValue: 0 }),
    ]);
  });
});

it('settles a reservation and moves reserved quota to used quota', async () => {
  const namespace = env.PROVON_GATEWAY_USAGE_STATE;
  const stub = namespace.get(namespace.idFromName('org_settle'));
  const usagePolicy = policy('settled', 10);
  const nowMs = 65_000;

  const reserved = await stub.fetch(
    operationRequest({
      op: 'reserve',
      input: {
        requestId: 'request_settle',
        policies: [usagePolicy],
        estimates: { requests: 1 },
        provider: null,
        model: null,
        nowMs,
      },
    }),
  );
  const reservedBody = await reserved.json<{
    ok: boolean;
    reservations: Array<Record<string, unknown>>;
  }>();
  expect(reservedBody.ok).toBe(true);

  await stub.fetch(
    operationRequest({
      op: 'settle',
      input: {
        reservations: reservedBody.reservations as never,
        actuals: { requests: 1 },
        status: 200,
        nowMs: 66_000,
      },
    }),
  );

  const usage = await stub.fetch(
    operationRequest({
      op: 'listPolicyUsage',
      input: { policies: [usagePolicy], nowMs: 66_000 },
    }),
  );
  expect(await usage.json()).toEqual([expect.objectContaining({ reservedValue: 0, usedValue: 1 })]);
});

it('cancels a reserved reservation and releases the held quota', async () => {
  const namespace = env.PROVON_GATEWAY_USAGE_STATE;
  const stub = namespace.get(namespace.idFromName('org_cancel'));
  const usagePolicy = policy('cancelled', 10);
  const nowMs = 65_000;

  const reserved = await stub.fetch(
    operationRequest({
      op: 'reserve',
      input: {
        requestId: 'request_cancel',
        policies: [usagePolicy],
        estimates: { requests: 2 },
        provider: null,
        model: null,
        nowMs,
      },
    }),
  );
  const reservedBody = await reserved.json<{
    ok: boolean;
    reservations: Array<Record<string, unknown>>;
  }>();
  expect(reservedBody.ok).toBe(true);

  await stub.fetch(
    operationRequest({
      op: 'cancel',
      input: {
        reservations: reservedBody.reservations as never,
        reason: 'test_cancel',
        nowMs: 66_000,
      },
    }),
  );

  const usage = await stub.fetch(
    operationRequest({
      op: 'listPolicyUsage',
      input: { policies: [usagePolicy], nowMs: 66_000 },
    }),
  );
  expect(await usage.json()).toEqual([expect.objectContaining({ reservedValue: 0, usedValue: 0 })]);
});

function operationRequest(operation: GatewayUsageRuntimeStateRequest): Request {
  return new Request('https://provon.internal/gateway-usage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(operation),
  });
}

function policy(id: string, limitValue: number): GatewayUsagePolicy {
  return {
    id,
    organizationId: 'org_1',
    projectId: 'project_1',
    apiKeyId: null,
    model: null,
    metric: 'requests',
    mode: 'rate_limit',
    limitValue,
    windowPolicy: 'minute',
    customWindowSeconds: null,
    timezone: 'UTC',
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
  };
}
