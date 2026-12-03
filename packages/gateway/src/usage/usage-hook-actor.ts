import type { RuntimeKeyedActor, RuntimeKeyedActorNamespace } from './keyed-actor.js';
import type { GatewayModelUsageHook } from './types.js';

export type GatewayModelUsageHookRequest =
  | { op: 'getUsageStatus'; organizationId: string }
  | {
      op: 'reserveModelCredits';
      input: Parameters<GatewayModelUsageHook['reserveModelCredits']>[0];
    }
  | {
      op: 'reserveRequestModelCredits';
      input: Parameters<GatewayModelUsageHook['reserveRequestModelCredits']>[0];
    }
  | {
      op: 'finishGatewayRequest';
      input: Parameters<GatewayModelUsageHook['finishGatewayRequest']>[0];
    }
  | {
      op: 'markModelCreditsStarted';
      input: Parameters<GatewayModelUsageHook['markModelCreditsStarted']>[0];
    }
  | { op: 'settleModelCredits'; input: Parameters<GatewayModelUsageHook['settleModelCredits']>[0] }
  | {
      op: 'markModelCreditsPending';
      input: Parameters<GatewayModelUsageHook['markModelCreditsPending']>[0];
    }
  | {
      op: 'cancelModelCreditsUnstarted';
      input: Parameters<GatewayModelUsageHook['cancelModelCreditsUnstarted']>[0];
    }
  | {
      op: 'reconcileModelCreditsDue';
      input: Parameters<GatewayModelUsageHook['reconcileModelCreditsDue']>[0];
    };

export type GatewayModelUsageHookResponse<T extends GatewayModelUsageHookRequest> = T extends {
  op: 'getUsageStatus';
}
  ? Awaited<ReturnType<GatewayModelUsageHook['getUsageStatus']>>
  : T extends { op: 'reserveRequestModelCredits' }
    ? Awaited<ReturnType<GatewayModelUsageHook['reserveRequestModelCredits']>>
    : T extends { op: 'reserveModelCredits' }
      ? Awaited<ReturnType<GatewayModelUsageHook['reserveModelCredits']>>
      : T extends { op: 'reconcileModelCreditsDue' }
        ? Awaited<ReturnType<GatewayModelUsageHook['reconcileModelCreditsDue']>>
        : null;

export class GatewayModelUsageHookActor implements RuntimeKeyedActor<
  GatewayModelUsageHookRequest,
  unknown
> {
  constructor(private readonly hook: GatewayModelUsageHook) {}

  async handle(request: GatewayModelUsageHookRequest): Promise<unknown> {
    switch (request.op) {
      case 'getUsageStatus':
        return this.hook.getUsageStatus(request.organizationId);
      case 'reserveModelCredits':
        return this.hook.reserveModelCredits(request.input);
      case 'reserveRequestModelCredits':
        return this.hook.reserveRequestModelCredits(request.input);
      case 'finishGatewayRequest':
        await this.hook.finishGatewayRequest(request.input);
        return null;
      case 'markModelCreditsStarted':
        await this.hook.markModelCreditsStarted(request.input);
        return null;
      case 'settleModelCredits':
        return this.hook.settleModelCredits(request.input);
      case 'markModelCreditsPending':
        await this.hook.markModelCreditsPending(request.input);
        return null;
      case 'cancelModelCreditsUnstarted':
        await this.hook.cancelModelCreditsUnstarted(request.input);
        return null;
      case 'reconcileModelCreditsDue':
        return this.hook.reconcileModelCreditsDue(request.input);
    }
  }
}

export class KeyedActorGatewayModelUsageHook implements GatewayModelUsageHook {
  constructor(
    private readonly actors: RuntimeKeyedActorNamespace<GatewayModelUsageHookRequest, unknown>,
  ) {}

  getUsageStatus(organizationId: string) {
    return this.call(organizationId, { op: 'getUsageStatus', organizationId });
  }

  reserveModelCredits(input: Parameters<GatewayModelUsageHook['reserveModelCredits']>[0]) {
    return this.call(input.organizationId, { op: 'reserveModelCredits', input });
  }

  reserveRequestModelCredits(
    input: Parameters<GatewayModelUsageHook['reserveRequestModelCredits']>[0],
  ) {
    return this.call(input.organizationId, { op: 'reserveRequestModelCredits', input });
  }

  async finishGatewayRequest(
    input: Parameters<GatewayModelUsageHook['finishGatewayRequest']>[0],
  ): Promise<void> {
    await this.call(input.organizationId, { op: 'finishGatewayRequest', input });
  }

  async markModelCreditsStarted(
    input: Parameters<GatewayModelUsageHook['markModelCreditsStarted']>[0],
  ): Promise<void> {
    await this.call(input.organizationId, { op: 'markModelCreditsStarted', input });
  }

  async settleModelCredits(
    input: Parameters<GatewayModelUsageHook['settleModelCredits']>[0],
  ): Promise<number> {
    const settled = await this.call(input.organizationId, { op: 'settleModelCredits', input });
    if (typeof settled !== 'number') {
      throw new Error('settleModelCredits must return the settled usage count');
    }
    return settled;
  }

  async markModelCreditsPending(
    input: Parameters<GatewayModelUsageHook['markModelCreditsPending']>[0],
  ): Promise<void> {
    await this.call(input.organizationId, { op: 'markModelCreditsPending', input });
  }

  async cancelModelCreditsUnstarted(
    input: Parameters<GatewayModelUsageHook['cancelModelCreditsUnstarted']>[0],
  ): Promise<void> {
    await this.call(input.organizationId, { op: 'cancelModelCreditsUnstarted', input });
  }

  reconcileModelCreditsDue(
    input: Parameters<GatewayModelUsageHook['reconcileModelCreditsDue']>[0],
  ) {
    return this.call(input.organizationId, { op: 'reconcileModelCreditsDue', input });
  }

  private async call<T extends GatewayModelUsageHookRequest>(
    organizationId: string,
    request: T,
  ): Promise<GatewayModelUsageHookResponse<T>> {
    return (await this.actors.dispatch(
      `usage-hook:${organizationId}`,
      request,
    )) as GatewayModelUsageHookResponse<T>;
  }
}
