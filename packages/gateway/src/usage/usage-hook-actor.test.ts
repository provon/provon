import { describe, expect, it, vi } from 'vitest';
import type { RuntimeKeyedActorNamespace } from './keyed-actor.js';
import {
  GatewayModelUsageHookActor,
  KeyedActorGatewayModelUsageHook,
  type GatewayModelUsageHookRequest,
} from './usage-hook-actor.js';
import type { GatewayModelUsageHook } from './types.js';

describe('KeyedActorGatewayModelUsageHook', () => {
  it('routes neutral hook operations through the per-organization actor namespace', async () => {
    const hook = new RecordingUsageHook();
    const actor = new GatewayModelUsageHookActor(hook);
    const dispatchedKeys: string[] = [];
    const actors: RuntimeKeyedActorNamespace<GatewayModelUsageHookRequest, unknown> = {
      dispatch: vi.fn(async (key: string, request: GatewayModelUsageHookRequest) => {
        dispatchedKeys.push(key);
        return actor.handle(request);
      }),
    };
    const credits = new KeyedActorGatewayModelUsageHook(actors);

    const reserve = await credits.reserveModelCredits({
      organizationId: 'org_1',
      projectId: 'project_1',
      keyId: 'key_1',
      idempotencyKey: 'idem-1',
      bodyHash: 'h1',
      provider: 'openai',
      model: 'gpt-4o-mini',
      maximumCredits: 100,
      priceVersion: 'pv1',
      nowMs: 100,
    });
    expect(reserve.ok).toBe(true);
    if (!reserve.ok) return;

    await credits.markModelCreditsStarted({
      organizationId: 'org_1',
      reservationId: reserve.reservationId,
      nowMs: 150,
    });
    await credits.settleModelCredits({
      organizationId: 'org_1',
      reservationId: reserve.reservationId,
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      priceVersion: 'pv1',
      result: { status: 200 },
      nowMs: 200,
    });
    await credits.reconcileModelCreditsDue({ organizationId: 'org_1', nowMs: 300 });

    expect(await credits.getUsageStatus('org_1')).toEqual({ organizationId: 'org_1' });
    expect(hook.calls).toEqual([
      'reserve:org_1',
      'markStarted:org_1',
      'settle:org_1',
      'reconcileDue:org_1',
    ]);
    expect(dispatchedKeys).toEqual([
      'usage-hook:org_1',
      'usage-hook:org_1',
      'usage-hook:org_1',
      'usage-hook:org_1',
      'usage-hook:org_1',
    ]);
  });
});

class RecordingUsageHook implements GatewayModelUsageHook {
  readonly calls: string[] = [];

  async getUsageStatus(organizationId: string) {
    return { organizationId };
  }

  async reserveModelCredits(input: Parameters<GatewayModelUsageHook['reserveModelCredits']>[0]) {
    this.calls.push(`reserve:${input.organizationId}`);
    return {
      ok: true as const,
      disposition: 'new' as const,
      reservationId: 'res-1',
      holdCredits: input.maximumCredits,
    };
  }

  async reserveRequestModelCredits() {
    return { ok: true as const };
  }

  async finishGatewayRequest() {}

  async markModelCreditsStarted(
    input: Parameters<GatewayModelUsageHook['markModelCreditsStarted']>[0],
  ) {
    this.calls.push(`markStarted:${input.organizationId}`);
  }

  async settleModelCredits(input: Parameters<GatewayModelUsageHook['settleModelCredits']>[0]) {
    this.calls.push(`settle:${input.organizationId}`);
    return 0;
  }

  async markModelCreditsPending() {}

  async cancelModelCreditsUnstarted() {}

  async reconcileModelCreditsDue(
    input: Parameters<GatewayModelUsageHook['reconcileModelCreditsDue']>[0],
  ) {
    this.calls.push(`reconcileDue:${input.organizationId}`);
    return { expired: [] };
  }
}
