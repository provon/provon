import { describe, expect, it } from 'vitest';
import { PermissiveGatewayModelUsageHook } from './usage-hook.js';

describe('PermissiveGatewayModelUsageHook', () => {
  it('allows community requests and settles zero neutral usage', async () => {
    const hook = new PermissiveGatewayModelUsageHook();
    const reserve = await hook.reserveModelCredits({
      organizationId: 'org_1',
      projectId: 'project_1',
      keyId: 'key_1',
      idempotencyKey: 'idem-1',
      bodyHash: 'body',
      provider: 'fixture',
      model: 'fixture/model',
      maximumCredits: 100,
      priceVersion: 'v1',
      nowMs: 1,
    });
    expect(reserve.ok).toBe(true);
    if (!reserve.ok) return;

    await hook.markModelCreditsStarted({
      organizationId: 'org_1',
      reservationId: reserve.reservationId,
      nowMs: 2,
    });
    await expect(
      hook.settleModelCredits({
        organizationId: 'org_1',
        reservationId: reserve.reservationId,
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
        priceVersion: 'v1',
        result: { status: 200 },
        nowMs: 3,
      }),
    ).resolves.toBe(0);
    await expect(
      hook.reconcileModelCreditsDue({ organizationId: 'org_1', nowMs: 4 }),
    ).resolves.toEqual({
      expired: [],
    });
    await expect(hook.getUsageStatus('org_1')).resolves.toEqual({ organizationId: 'org_1' });
  });
});
