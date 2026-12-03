import { describe, expect, it, vi } from 'vitest';
import type { RuntimeKeyedActorNamespace } from './keyed-actor.js';
import {
  ActorGatewayUsageRuntimeStateStore,
  createGatewayUsageLimitStore,
  GatewayUsageRuntimeStateActor,
  InMemoryGatewayUsageRuntimeStateStore,
  gatewayUsageRuntimeStateKey,
  type GatewayUsagePolicy,
  type GatewayUsagePolicyStore,
  type GatewayUsageRuntimeStateRequest,
} from './limits.js';

describe('ActorGatewayUsageRuntimeStateStore', () => {
  it('routes one organization admission batch through its runtime actor', async () => {
    const nowMs = 65_000;
    const allowed = usagePolicy('policy_allowed', 100);
    const blocked = usagePolicy('policy_blocked', 0);

    const dispatched: Array<{ key: string; op: GatewayUsageRuntimeStateRequest['op'] }> = [];
    const actor = new GatewayUsageRuntimeStateActor(new InMemoryGatewayUsageRuntimeStateStore());
    const actors: RuntimeKeyedActorNamespace<GatewayUsageRuntimeStateRequest, unknown> = {
      dispatch: vi.fn(async (key: string, request: GatewayUsageRuntimeStateRequest) => {
        dispatched.push({ key, op: request.op });
        return actor.handle(request);
      }),
    };
    const store = new ActorGatewayUsageRuntimeStateStore(actors);

    const result = await store.reserve({
      requestId: 'req_1',
      policies: [allowed, blocked],
      estimates: { requests: 1 },
      provider: 'openai',
      model: 'gpt-4o',
      nowMs,
    });

    expect(result).toMatchObject({
      ok: false,
      violation: { policyId: 'policy_blocked', requestedValue: 1 },
    });
    expect(dispatched.map((entry) => entry.key)).toEqual([runtimeStateKey()]);
    expect(dispatched.map((entry) => entry.op)).toEqual(['reserve']);

    await expect(store.listPolicyUsage({ policies: [allowed, blocked], nowMs })).resolves.toEqual([
      expect.objectContaining({ policyId: 'policy_allowed', reservedValue: 0, usedValue: 0 }),
      expect.objectContaining({ policyId: 'policy_blocked', reservedValue: 0, usedValue: 0 }),
    ]);
    expect(dispatched.map((entry) => entry.key)).toEqual([runtimeStateKey(), runtimeStateKey()]);
    expect(dispatched.map((entry) => entry.op)).toEqual(['reserve', 'listPolicyUsage']);
  });
});

describe('createGatewayUsageLimitStore', () => {
  it('reuses already loaded policies when listing policy usage', async () => {
    const nowMs = 65_000;
    const policy = usagePolicy('policy_1', 100);
    let listPoliciesCalls = 0;
    const policies: GatewayUsagePolicyStore = {
      async listPolicies() {
        listPoliciesCalls += 1;
        return [policy];
      },
      async createPolicy() {
        throw new Error('not implemented');
      },
      async updatePolicy() {
        throw new Error('not implemented');
      },
      async deletePolicy() {
        throw new Error('not implemented');
      },
      async listActivePolicies() {
        return [policy];
      },
    };
    const store = createGatewayUsageLimitStore({
      policies,
      runtimeState: new InMemoryGatewayUsageRuntimeStateStore(),
    });

    await expect(store.listPolicyUsage({ policies: [policy], nowMs })).resolves.toEqual([
      expect.objectContaining({ policyId: 'policy_1', availableValue: 100 }),
    ]);
    expect(listPoliciesCalls).toBe(0);

    await store.listPolicyUsage({ organizationId: 'org_1', projectId: 'project_1', nowMs });
    expect(listPoliciesCalls).toBe(1);
  });
});

function usagePolicy(id: string, limitValue: number): GatewayUsagePolicy {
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

function runtimeStateKey(): string {
  return gatewayUsageRuntimeStateKey({
    organizationId: 'org_1',
  });
}
