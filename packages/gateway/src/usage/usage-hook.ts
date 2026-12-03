import type { GatewayModelUsageHook } from './types.js';

/**
 * Community deployment hook. It lets every request proceed while returning the
 * neutral lifecycle events the Gateway needs; it owns no wallet, plan, quota
 * or payment state. Commercial deployments replace this with a private adapter.
 */
export class PermissiveGatewayModelUsageHook implements GatewayModelUsageHook {
  async getUsageStatus(organizationId: string) {
    return { organizationId };
  }

  async reserveModelCredits(input: Parameters<GatewayModelUsageHook['reserveModelCredits']>[0]) {
    return {
      ok: true as const,
      disposition: 'new' as const,
      reservationId: `usage-${crypto.randomUUID()}`,
      holdNanos: input.maximumModelCostNanos,
    };
  }

  async reserveRequestModelCredits() {
    return { ok: true as const };
  }

  async finishGatewayRequest(): Promise<void> {}

  async markModelCreditsStarted(): Promise<void> {}

  async settleModelCredits(): Promise<number> {
    return 0;
  }

  async markModelCreditsPending(): Promise<void> {}

  async cancelModelCreditsUnstarted(): Promise<void> {}

  async reconcileModelCreditsDue(): Promise<{ expired: string[] }> {
    return { expired: [] };
  }
}

export function createPermissiveGatewayModelUsageHook(): GatewayModelUsageHook {
  return new PermissiveGatewayModelUsageHook();
}
