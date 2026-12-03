import {
  ActorGatewayUsageRuntimeStateStore,
  GatewayUsageRuntimeStateActor,
  gatewayUsageRuntimeStateKey,
  resolveGatewayUsageWindow,
  type GatewayUsageDecision,
  type GatewayUsagePolicy,
  type GatewayUsageReservation,
  type GatewayUsageRuntimeStateRequest,
  type GatewayUsageRuntimeStateStore,
  type GatewayUsageViolation,
} from '@provon/gateway/usage/limits';
import { createGatewayUsageReservationId } from '@provon/gateway/usage/usage-ids';
import { DurableObject } from 'cloudflare:workers';
import {
  CloudflareDurableObjectActorNamespace,
  json,
} from '../../platform/durable-object-actor.js';
import type { GatewayEnv } from '../../env.js';

interface GatewayUsageWindowState {
  policyId: string;
  windowStart: number;
  windowEnd: number | null;
  usedValue: number;
  reservedValue: number;
  requestCount: number;
  updatedAt: number;
}

export function createCloudflareGatewayUsageRuntimeStateStore(
  namespace: DurableObjectNamespace,
): GatewayUsageRuntimeStateStore {
  return new ActorGatewayUsageRuntimeStateStore(
    new CloudflareDurableObjectActorNamespace<GatewayUsageRuntimeStateRequest>(
      namespace,
      'gateway-usage',
    ),
  );
}

export class GatewayUsageStateDurableObject extends DurableObject<GatewayEnv> {
  private readonly actor: GatewayUsageRuntimeStateActor;

  constructor(ctx: DurableObjectState, env: GatewayEnv) {
    super(ctx, env);
    this.actor = new GatewayUsageRuntimeStateActor(
      new DurableObjectGatewayUsageRuntimeStateStore(this.ctx.storage),
    );
  }

  override async fetch(request: Request): Promise<Response> {
    try {
      const operation = (await request.json()) as GatewayUsageRuntimeStateRequest;
      return json(await this.actor.handle(operation));
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }
}

export class DurableObjectGatewayUsageRuntimeStateStore implements GatewayUsageRuntimeStateStore {
  constructor(private readonly storage: DurableObjectStorage) {}

  async listPolicyUsage(input: Parameters<GatewayUsageRuntimeStateStore['listPolicyUsage']>[0]) {
    return Promise.all(
      input.policies.map(async (policy) => {
        const window = resolveGatewayUsageWindow({
          windowPolicy: policy.windowPolicy,
          customWindowSeconds: policy.customWindowSeconds,
          nowMs: input.nowMs,
        });
        const state = await this.readWindow(policy.id, window.windowStartMs);
        return {
          policyId: policy.id,
          windowStart: window.windowStartMs,
          windowEnd: window.windowEndMs,
          usedValue: state?.usedValue ?? 0,
          reservedValue: state?.reservedValue ?? 0,
          requestCount: state?.requestCount ?? 0,
          availableValue: roundUsage(
            Math.max(0, policy.limitValue - (state?.usedValue ?? 0) - (state?.reservedValue ?? 0)),
          ),
          updatedAt: state?.updatedAt ?? input.nowMs,
        };
      }),
    );
  }

  async reserve(input: Parameters<GatewayUsageRuntimeStateStore['reserve']>[0]) {
    return this.storage.transaction((transaction) => this.reserveInTransaction(transaction, input));
  }

  private async reserveInTransaction(
    storage: DurableObjectTransaction,
    input: Parameters<GatewayUsageRuntimeStateStore['reserve']>[0],
  ) {
    const prepared = [...input.policies]
      .sort(policySort)
      .map((policy) => {
        const reservationValue = roundUsage(input.estimates[policy.metric] ?? 0);
        const window = resolveGatewayUsageWindow({
          windowPolicy: policy.windowPolicy,
          customWindowSeconds: policy.customWindowSeconds,
          nowMs: input.nowMs,
        });
        return {
          policy,
          reservationValue,
          window,
          windowKey: windowStorageKey(policy.id, window.windowStartMs),
        };
      })
      .filter((entry) => entry.reservationValue > 0);
    const storedWindows = await storage.get<GatewayUsageWindowState>(
      prepared.map((entry) => entry.windowKey),
    );
    const reservations: GatewayUsageReservation[] = [];
    const decisions: GatewayUsageDecision[] = [];
    const writes: Record<string, GatewayUsageWindowState | GatewayUsageReservation> = {};
    for (const entry of prepared) {
      const { policy, reservationValue, window, windowKey } = entry;
      const state =
        storedWindows.get(windowKey) ??
        ({
          policyId: policy.id,
          windowStart: window.windowStartMs,
          windowEnd: window.windowEndMs,
          usedValue: 0,
          reservedValue: 0,
          requestCount: 0,
          updatedAt: input.nowMs,
        } satisfies GatewayUsageWindowState);
      if (state.usedValue + state.reservedValue + reservationValue > policy.limitValue) {
        return {
          ok: false as const,
          violation: {
            policyId: policy.id,
            metric: policy.metric,
            mode: policy.mode,
            reason: violationReason(policy),
            limitValue: policy.limitValue,
            currentValue: roundUsage(state.usedValue + state.reservedValue),
            requestedValue: reservationValue,
            windowStart: window.windowStartMs,
            windowEnd: window.windowEndMs,
          } satisfies GatewayUsageViolation,
        };
      }
      const usedValue = state.usedValue;
      state.reservedValue = roundUsage(state.reservedValue + reservationValue);
      state.requestCount += 1;
      state.updatedAt = input.nowMs;
      writes[windowKey] = state;
      const reservation: GatewayUsageReservation = {
        id: createGatewayUsageReservationId(),
        runtimeStateKey: gatewayUsageRuntimeStateKey({
          organizationId: policy.organizationId,
        }),
        requestId: input.requestId,
        policyId: policy.id,
        windowStart: window.windowStartMs,
        metric: policy.metric,
        reservedValue: reservationValue,
        actualValue: null,
        status: 'reserved',
        provider: input.provider,
        model: input.model,
        cancelReason: null,
        createdAt: input.nowMs,
        updatedAt: input.nowMs,
        settledAt: null,
        cancelledAt: null,
      };
      writes[reservationStorageKey(reservation.id)] = reservation;
      reservations.push(reservation);
      decisions.push({
        policyId: policy.id,
        metric: policy.metric,
        mode: policy.mode,
        limitValue: policy.limitValue,
        reservedValue: reservationValue,
        windowStart: window.windowStartMs,
        windowEnd: window.windowEndMs,
        usedValue,
        reservedValueAfter: state.reservedValue,
        remainingValue: roundUsage(
          Math.max(0, policy.limitValue - state.usedValue - state.reservedValue),
        ),
      });
    }
    if (Object.keys(writes).length > 0) await storage.put(writes);
    return { ok: true as const, reservations, decisions };
  }

  async settle(input: Parameters<GatewayUsageRuntimeStateStore['settle']>[0]): Promise<void> {
    for (const reservation of input.reservations) {
      await this.storage.transaction((transaction) =>
        this.settleReservation(transaction, reservation, input),
      );
    }
  }

  private async settleReservation(
    transaction: DurableObjectTransaction,
    reservation: GatewayUsageReservation,
    input: Parameters<GatewayUsageRuntimeStateStore['settle']>[0],
  ): Promise<void> {
    const stored = await transaction.get<GatewayUsageReservation>(
      reservationStorageKey(reservation.id),
    );
    if (!stored || stored.status !== 'reserved') return;
    const actualValue = roundUsage(
      Math.max(0, input.actuals[stored.metric] ?? stored.reservedValue),
    );
    const windowKey = windowStorageKey(stored.policyId, stored.windowStart);
    const state = await transaction.get<GatewayUsageWindowState>(windowKey);
    if (state) {
      state.reservedValue = roundUsage(Math.max(0, state.reservedValue - stored.reservedValue));
      state.usedValue = roundUsage(state.usedValue + actualValue);
      state.updatedAt = input.nowMs;
      await transaction.put(windowKey, state);
    }
    await transaction.delete(reservationStorageKey(stored.id));
  }

  async cancel(input: Parameters<GatewayUsageRuntimeStateStore['cancel']>[0]): Promise<void> {
    for (const reservation of input.reservations) {
      await this.storage.transaction((transaction) =>
        this.cancelReservation(transaction, reservation, input),
      );
    }
  }

  private async cancelReservation(
    transaction: DurableObjectTransaction,
    reservation: GatewayUsageReservation,
    input: Parameters<GatewayUsageRuntimeStateStore['cancel']>[0],
  ): Promise<void> {
    const stored = await transaction.get<GatewayUsageReservation>(
      reservationStorageKey(reservation.id),
    );
    if (!stored || stored.status !== 'reserved') return;
    const windowKey = windowStorageKey(stored.policyId, stored.windowStart);
    const state = await transaction.get<GatewayUsageWindowState>(windowKey);
    if (state) {
      state.reservedValue = roundUsage(Math.max(0, state.reservedValue - stored.reservedValue));
      state.updatedAt = input.nowMs;
      await transaction.put(windowKey, state);
    }
    await transaction.delete(reservationStorageKey(stored.id));
  }

  async releaseStaleReservations(input: {
    olderThanMs: number;
    nowMs: number;
    limit?: number;
  }): Promise<{ cancelled: number; releasedValue: number }> {
    const cutoff = input.nowMs - input.olderThanMs;
    const reservations = [
      ...(
        await this.storage.list<GatewayUsageReservation>({
          prefix: 'reservation:',
        })
      ).values(),
    ]
      .filter((reservation) => reservation.status === 'reserved' && reservation.createdAt <= cutoff)
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, input.limit ?? 100);
    await this.cancel({
      reservations,
      reason: 'stale_gateway_usage_reservation_reconciled',
      nowMs: input.nowMs,
    });
    return {
      cancelled: reservations.length,
      releasedValue: roundUsage(
        reservations.reduce((sum, reservation) => sum + reservation.reservedValue, 0),
      ),
    };
  }

  private readWindow(
    policyId: string,
    windowStart: number,
    storage: DurableObjectStorage | DurableObjectTransaction = this.storage,
  ) {
    return storage.get<GatewayUsageWindowState>(windowStorageKey(policyId, windowStart));
  }
}

function windowStorageKey(policyId: string, windowStart: number): string {
  return `window:${policyId}:${windowStart}`;
}

function reservationStorageKey(id: string): string {
  return `reservation:${id}`;
}

function policySort(a: GatewayUsagePolicy, b: GatewayUsagePolicy): number {
  return (
    (a.apiKeyId ?? '').localeCompare(b.apiKeyId ?? '') ||
    (a.projectId ?? '').localeCompare(b.projectId ?? '') ||
    (a.model ?? '').localeCompare(b.model ?? '') ||
    a.metric.localeCompare(b.metric) ||
    a.id.localeCompare(b.id)
  );
}

function violationReason(policy: GatewayUsagePolicy): GatewayUsageViolation['reason'] {
  if (policy.metric === 'cost_usd') return 'cost_budget_exceeded';
  if (policy.metric === 'requests') return 'rpm_exceeded';
  if (policy.mode === 'budget') return 'token_budget_exceeded';
  return 'tpm_exceeded';
}

function roundUsage(value: number): number {
  return Number(value.toFixed(12));
}
