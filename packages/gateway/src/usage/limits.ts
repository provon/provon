import { createGatewayUsageReservationId } from './usage-ids.js';
import type { RuntimeKeyedActor, RuntimeKeyedActorNamespace } from './keyed-actor.js';
import { parseJsonRecord } from '../http/json.js';

export const GATEWAY_USAGE_SCOPE_TYPES = [
  'organization',
  'project',
  'api_key',
  'model_per_organization',
  'model_per_project',
  'model_per_api_key',
] as const;
export type GatewayUsageScopeType = (typeof GATEWAY_USAGE_SCOPE_TYPES)[number];

export const PROJECT_API_KEY_USAGE_SCOPE_TYPES = ['api_key', 'model_per_api_key'] as const;
export type ProjectApiKeyUsageScopeType = (typeof PROJECT_API_KEY_USAGE_SCOPE_TYPES)[number];

export const GATEWAY_USAGE_METRICS = ['requests', 'tokens', 'cost_usd'] as const;
export type GatewayUsageMetric = (typeof GATEWAY_USAGE_METRICS)[number];

export const GATEWAY_USAGE_MODES = ['rate_limit', 'budget'] as const;
export type GatewayUsageMode = (typeof GATEWAY_USAGE_MODES)[number];

export type GatewayUsageEventType = 'gateway.usage.threshold_crossed' | 'gateway.usage.violation';

export const GATEWAY_USAGE_WINDOW_POLICIES = [
  'minute',
  'hour',
  'day',
  'week',
  'month',
  'quarter',
  'year',
  'custom',
  'lifetime',
] as const;
export type GatewayUsageWindowPolicy = (typeof GATEWAY_USAGE_WINDOW_POLICIES)[number];

export interface GatewayUsagePolicy {
  id: string;
  organizationId: string;
  projectId: string | null;
  apiKeyId: string | null;
  model: string | null;
  metric: GatewayUsageMetric;
  mode: GatewayUsageMode;
  limitValue: number;
  windowPolicy: GatewayUsageWindowPolicy;
  customWindowSeconds: number | null;
  timezone: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface GatewayUsageReservation {
  id: string;
  runtimeStateKey: string;
  requestId: string;
  policyId: string;
  windowStart: number;
  metric: GatewayUsageMetric;
  reservedValue: number;
  actualValue: number | null;
  status: 'reserved' | 'settled' | 'cancelled';
  provider: string | null;
  model: string | null;
  cancelReason: string | null;
  createdAt: number;
  updatedAt: number;
  settledAt: number | null;
  cancelledAt: number | null;
}

export interface GatewayUsageDecision {
  policyId: string;
  metric: GatewayUsageMetric;
  mode: GatewayUsageMode;
  limitValue: number;
  reservedValue: number;
  windowStart: number;
  windowEnd: number | null;
  usedValue: number;
  reservedValueAfter: number;
  remainingValue: number;
}

export interface GatewayUsageViolation {
  policyId: string;
  metric: GatewayUsageMetric;
  mode: GatewayUsageMode;
  reason: 'rpm_exceeded' | 'tpm_exceeded' | 'token_budget_exceeded' | 'cost_budget_exceeded';
  limitValue: number;
  currentValue: number;
  requestedValue: number;
  windowStart: number;
  windowEnd: number | null;
}

export interface GatewayUsageEvent {
  id: string;
  type: GatewayUsageEventType;
  organizationId: string;
  projectId: string;
  apiKeyId: string | null;
  requestId: string | null;
  policyId: string;
  scopeType: GatewayUsageScopeType;
  scopeId: string;
  model: string | null;
  metric: GatewayUsageMetric;
  mode: GatewayUsageMode;
  reason?: GatewayUsageViolation['reason'];
  limitValue: number;
  usedValue: number;
  reservedValue: number;
  remainingValue: number;
  requestedValue?: number;
  thresholdPct?: number;
  windowStart: number;
  windowEnd: number | null;
  occurredAt: number;
}

export interface GatewayUsageEventPublisher {
  publish(event: GatewayUsageEvent): Promise<void>;
}

export interface GatewayUsagePolicyUsageSummary {
  policyId: string;
  windowStart: number;
  windowEnd: number | null;
  usedValue: number;
  reservedValue: number;
  requestCount: number;
  availableValue: number;
  updatedAt: number;
}

export interface CreateGatewayUsagePolicyInput {
  organizationId: string;
  projectId?: string | null;
  apiKeyId?: string | null;
  model?: string | null;
  metric: GatewayUsageMetric;
  mode: GatewayUsageMode;
  limitValue: number;
  windowPolicy: GatewayUsageWindowPolicy;
  customWindowSeconds?: number | null;
  enabled?: boolean;
}

export interface UpdateGatewayUsagePolicyInput {
  organizationId: string;
  projectId?: string | null;
  apiKeyId?: string | null;
  policyId: string;
  enabled?: boolean;
  limitValue?: number;
  windowPolicy?: GatewayUsageWindowPolicy;
  customWindowSeconds?: number | null;
}

export interface DeleteGatewayUsagePolicyInput {
  organizationId: string;
  projectId?: string | null;
  apiKeyId?: string | null;
  policyId: string;
}

export interface GatewayUsagePolicyStore {
  listPolicies(input: {
    organizationId: string;
    projectId?: string | null;
    apiKeyId?: string | null;
    metric?: GatewayUsageMetric;
    mode?: GatewayUsageMode;
  }): Promise<GatewayUsagePolicy[]>;

  createPolicy(input: CreateGatewayUsagePolicyInput): Promise<GatewayUsagePolicy>;

  updatePolicy(input: UpdateGatewayUsagePolicyInput): Promise<GatewayUsagePolicy>;

  deletePolicy(input: DeleteGatewayUsagePolicyInput): Promise<void>;

  listActivePolicies(input: {
    organizationId: string;
    projectId: string;
    apiKeyId: string | null;
    model?: string | null;
    nowMs: number;
  }): Promise<GatewayUsagePolicy[]>;
}

export interface GatewayRuntimeUsagePolicyStore {
  listRuntimePolicies(input: {
    organizationId: string;
    /** When omitted the organization's whole policy set is returned. */
    projectId?: string;
    nowMs: number;
  }): Promise<GatewayUsagePolicy[]>;
}

export interface GatewayUsageRuntimeStateStore {
  listPolicyUsage(input: {
    policies: readonly GatewayUsagePolicy[];
    nowMs: number;
  }): Promise<GatewayUsagePolicyUsageSummary[]>;

  reserve(input: {
    requestId: string;
    policies: GatewayUsagePolicy[];
    estimates: Partial<Record<GatewayUsageMetric, number>>;
    provider: string | null;
    model: string | null;
    nowMs: number;
  }): Promise<
    | { ok: true; reservations: GatewayUsageReservation[]; decisions: GatewayUsageDecision[] }
    | { ok: false; violation: GatewayUsageViolation }
  >;

  settle(input: {
    reservations: GatewayUsageReservation[];
    actuals: Partial<Record<GatewayUsageMetric, number>>;
    status: number;
    nowMs: number;
  }): Promise<void>;

  cancel(input: {
    reservations: GatewayUsageReservation[];
    reason: string;
    nowMs: number;
  }): Promise<void>;

  releaseStaleReservations(input: {
    olderThanMs: number;
    nowMs: number;
    limit?: number;
  }): Promise<{ cancelled: number; releasedValue: number }>;
}

export type GatewayUsageLimitPolicyUsageQuery =
  | {
      policies: readonly GatewayUsagePolicy[];
      nowMs: number;
    }
  | {
      organizationId: string;
      projectId?: string | null;
      apiKeyId?: string | null;
      nowMs: number;
    };

export interface GatewayUsageLimitStore
  extends GatewayUsagePolicyStore, Omit<GatewayUsageRuntimeStateStore, 'listPolicyUsage'> {
  listPolicyUsage(
    input: GatewayUsageLimitPolicyUsageQuery,
  ): Promise<GatewayUsagePolicyUsageSummary[]>;
}

export function createGatewayUsageLimitStore(input: {
  policies: GatewayUsagePolicyStore;
  runtimeState: GatewayUsageRuntimeStateStore;
}): GatewayUsageLimitStore {
  return {
    listPolicies: (query) => input.policies.listPolicies(query),
    createPolicy: (query) => input.policies.createPolicy(query),
    updatePolicy: (query) => input.policies.updatePolicy(query),
    deletePolicy: (query) => input.policies.deletePolicy(query),
    listActivePolicies: (query) => input.policies.listActivePolicies(query),
    listPolicyUsage: async (query) => {
      if ('policies' in query) {
        return input.runtimeState.listPolicyUsage({ policies: query.policies, nowMs: query.nowMs });
      }
      const policies = await input.policies.listPolicies({
        organizationId: query.organizationId,
        ...(query.projectId !== undefined ? { projectId: query.projectId } : {}),
        ...(query.apiKeyId !== undefined ? { apiKeyId: query.apiKeyId } : {}),
      });
      return input.runtimeState.listPolicyUsage({ policies, nowMs: query.nowMs });
    },
    reserve: (query) => input.runtimeState.reserve(query),
    settle: (query) => input.runtimeState.settle(query),
    cancel: (query) => input.runtimeState.cancel(query),
    releaseStaleReservations: (query) => input.runtimeState.releaseStaleReservations(query),
  };
}

export function filterActiveGatewayUsagePolicies(
  policies: readonly GatewayUsagePolicy[],
  input: {
    organizationId: string;
    projectId: string;
    apiKeyId: string | null;
    model?: string | null;
  },
): GatewayUsagePolicy[] {
  return policies.filter((policy) => gatewayUsagePolicyMatches(policy, input));
}

export function gatewayUsagePolicyMatches(
  policy: GatewayUsagePolicy,
  input: {
    organizationId: string;
    projectId: string;
    apiKeyId: string | null;
    model?: string | null;
  },
): boolean {
  if (!policy.enabled || policy.deletedAt !== null) return false;
  if (policy.organizationId !== input.organizationId) return false;
  if (policy.projectId !== null && policy.projectId !== input.projectId) return false;
  if (policy.apiKeyId !== null && policy.apiKeyId !== input.apiKeyId) return false;
  if (input.model !== undefined && policy.model !== null && policy.model !== input.model)
    return false;
  return true;
}

/**
 * Derives the human-readable scope descriptor for an emitted event. The scope
 * is fully determined by the policy's org/project/apiKey/model columns, so it
 * is not stored on the row.
 */
export function usagePolicyScope(
  policy: Pick<GatewayUsagePolicy, 'organizationId' | 'projectId' | 'apiKeyId' | 'model'>,
): {
  scopeType: GatewayUsageScopeType;
  scopeId: string;
} {
  if (policy.apiKeyId !== null) {
    return {
      scopeType: policy.model !== null ? 'model_per_api_key' : 'api_key',
      scopeId: policy.apiKeyId,
    };
  }
  if (policy.projectId !== null) {
    return {
      scopeType: policy.model !== null ? 'model_per_project' : 'project',
      scopeId: policy.projectId,
    };
  }
  return {
    scopeType: policy.model !== null ? 'model_per_organization' : 'organization',
    scopeId: policy.organizationId,
  };
}

interface GatewayUsageWindowState {
  policyId: string;
  windowStart: number;
  windowEnd: number | null;
  usedValue: number;
  reservedValue: number;
  requestCount: number;
  updatedAt: number;
}

export interface GatewayUsageRuntimeStateSnapshot {
  windows: GatewayUsageWindowState[];
  reservations: GatewayUsageReservation[];
}

export class InMemoryGatewayUsageRuntimeStateStore implements GatewayUsageRuntimeStateStore {
  private readonly windows = new Map<string, GatewayUsageWindowState>();
  private readonly reservations = new Map<string, GatewayUsageReservation>();

  constructor(snapshot?: GatewayUsageRuntimeStateSnapshot) {
    for (const window of snapshot?.windows ?? []) {
      this.windows.set(windowKey(window.policyId, window.windowStart), { ...window });
    }
    for (const reservation of snapshot?.reservations ?? []) {
      this.reservations.set(reservation.id, { ...reservation });
    }
  }

  snapshot(): GatewayUsageRuntimeStateSnapshot {
    return {
      windows: [...this.windows.values()].map((window) => ({ ...window })),
      reservations: [...this.reservations.values()].map((reservation) => ({ ...reservation })),
    };
  }

  async listPolicyUsage(input: {
    policies: readonly GatewayUsagePolicy[];
    nowMs: number;
  }): Promise<GatewayUsagePolicyUsageSummary[]> {
    return input.policies.map((policy) => {
      const window = resolveGatewayUsageWindow({
        windowPolicy: policy.windowPolicy,
        customWindowSeconds: policy.customWindowSeconds,
        nowMs: input.nowMs,
      });
      const state = this.windows.get(windowKey(policy.id, window.windowStartMs));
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
    });
  }

  async reserve(input: {
    requestId: string;
    policies: GatewayUsagePolicy[];
    estimates: Partial<Record<GatewayUsageMetric, number>>;
    provider: string | null;
    model: string | null;
    nowMs: number;
  }): Promise<
    | { ok: true; reservations: GatewayUsageReservation[]; decisions: GatewayUsageDecision[] }
    | { ok: false; violation: GatewayUsageViolation }
  > {
    const reservations: GatewayUsageReservation[] = [];
    const decisions: GatewayUsageDecision[] = [];
    for (const policy of [...input.policies].sort(policySort)) {
      const reservationValue = roundUsage(input.estimates[policy.metric] ?? 0);
      if (reservationValue <= 0) continue;
      const window = resolveGatewayUsageWindow({
        windowPolicy: policy.windowPolicy,
        customWindowSeconds: policy.customWindowSeconds,
        nowMs: input.nowMs,
      });
      const key = windowKey(policy.id, window.windowStartMs);
      const state =
        this.windows.get(key) ??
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
        await this.cancel({
          reservations,
          reason: 'usage_policy_reserve_failed',
          nowMs: input.nowMs,
        });
        return {
          ok: false,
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
          },
        };
      }
      state.reservedValue = roundUsage(state.reservedValue + reservationValue);
      state.requestCount += 1;
      state.updatedAt = input.nowMs;
      this.windows.set(key, state);

      const reservation: GatewayUsageReservation = {
        id: createGatewayUsageReservationId(),
        runtimeStateKey: runtimeStateKeyForPolicy(policy, input.nowMs),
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
      this.reservations.set(reservation.id, reservation);
      reservations.push(reservation);
      decisions.push({
        policyId: policy.id,
        metric: policy.metric,
        mode: policy.mode,
        limitValue: policy.limitValue,
        reservedValue: reservationValue,
        windowStart: window.windowStartMs,
        windowEnd: window.windowEndMs,
        usedValue: state.usedValue,
        reservedValueAfter: state.reservedValue,
        remainingValue: roundUsage(
          Math.max(0, policy.limitValue - state.usedValue - state.reservedValue),
        ),
      });
    }
    return { ok: true, reservations, decisions };
  }

  async settle(input: {
    reservations: GatewayUsageReservation[];
    actuals: Partial<Record<GatewayUsageMetric, number>>;
    status: number;
    nowMs: number;
  }): Promise<void> {
    void input.status;
    for (const reservation of input.reservations) {
      const stored = this.reservations.get(reservation.id);
      if (!stored || stored.status !== 'reserved') continue;
      const actualValue = roundUsage(
        Math.max(0, input.actuals[stored.metric] ?? stored.reservedValue),
      );
      const key = windowKey(stored.policyId, stored.windowStart);
      const state = this.windows.get(key);
      if (state) {
        state.reservedValue = roundUsage(Math.max(0, state.reservedValue - stored.reservedValue));
        state.usedValue = roundUsage(state.usedValue + actualValue);
        state.updatedAt = input.nowMs;
      }
      this.reservations.set(stored.id, {
        ...stored,
        actualValue,
        status: 'settled',
        updatedAt: input.nowMs,
        settledAt: input.nowMs,
      });
    }
  }

  async cancel(input: {
    reservations: GatewayUsageReservation[];
    reason: string;
    nowMs: number;
  }): Promise<void> {
    for (const reservation of input.reservations) {
      const stored = this.reservations.get(reservation.id);
      if (!stored || stored.status !== 'reserved') continue;
      const key = windowKey(stored.policyId, stored.windowStart);
      const state = this.windows.get(key);
      if (state) {
        state.reservedValue = roundUsage(Math.max(0, state.reservedValue - stored.reservedValue));
        state.updatedAt = input.nowMs;
      }
      this.reservations.set(stored.id, {
        ...stored,
        status: 'cancelled',
        cancelReason: input.reason,
        updatedAt: input.nowMs,
        cancelledAt: input.nowMs,
      });
    }
  }

  async releaseStaleReservations(input: {
    olderThanMs: number;
    nowMs: number;
    limit?: number;
  }): Promise<{ cancelled: number; releasedValue: number }> {
    const cutoff = input.nowMs - input.olderThanMs;
    const candidates = [...this.reservations.values()]
      .filter((reservation) => reservation.status === 'reserved' && reservation.createdAt <= cutoff)
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, input.limit ?? 100);
    await this.cancel({
      reservations: candidates,
      reason: 'stale_gateway_usage_reservation_reconciled',
      nowMs: input.nowMs,
    });
    return {
      cancelled: candidates.length,
      releasedValue: roundUsage(
        candidates.reduce((sum, reservation) => sum + reservation.reservedValue, 0),
      ),
    };
  }
}

export type GatewayUsageRuntimeStateRequest =
  | {
      op: 'listPolicyUsage';
      input: Parameters<GatewayUsageRuntimeStateStore['listPolicyUsage']>[0];
    }
  | { op: 'reserve'; input: Parameters<GatewayUsageRuntimeStateStore['reserve']>[0] }
  | { op: 'settle'; input: Parameters<GatewayUsageRuntimeStateStore['settle']>[0] }
  | { op: 'cancel'; input: Parameters<GatewayUsageRuntimeStateStore['cancel']>[0] };

export type GatewayUsageRuntimeStateResponse<T extends GatewayUsageRuntimeStateRequest> =
  T extends { op: 'listPolicyUsage' }
    ? Awaited<ReturnType<GatewayUsageRuntimeStateStore['listPolicyUsage']>>
    : T extends { op: 'reserve' }
      ? Awaited<ReturnType<GatewayUsageRuntimeStateStore['reserve']>>
      : T extends { op: 'settle' | 'cancel' }
        ? null
        : never;

export class GatewayUsageRuntimeStateActor implements RuntimeKeyedActor<
  GatewayUsageRuntimeStateRequest,
  unknown
> {
  constructor(private readonly store: GatewayUsageRuntimeStateStore) {}

  async handle(request: GatewayUsageRuntimeStateRequest): Promise<unknown> {
    if (request.op === 'listPolicyUsage') {
      return this.store.listPolicyUsage(request.input);
    }
    if (request.op === 'reserve') {
      return this.store.reserve(request.input);
    }
    if (request.op === 'settle') {
      await this.store.settle(request.input);
      return null;
    }
    if (request.op === 'cancel') {
      await this.store.cancel(request.input);
      return null;
    }
    throw new Error('unknown gateway usage runtime state operation');
  }
}

export class ActorGatewayUsageRuntimeStateStore implements GatewayUsageRuntimeStateStore {
  constructor(
    private readonly actors: RuntimeKeyedActorNamespace<GatewayUsageRuntimeStateRequest, unknown>,
  ) {}

  async listPolicyUsage(input: Parameters<GatewayUsageRuntimeStateStore['listPolicyUsage']>[0]) {
    const groups = policiesByRuntimeState(input.policies, input.nowMs);
    const summaries = await Promise.all(
      [...groups.entries()].map(([runtimeStateKey, policies]) =>
        this.call(runtimeStateKey, {
          op: 'listPolicyUsage',
          input: { policies, nowMs: input.nowMs },
        }),
      ),
    );
    return summaries.flat();
  }

  async reserve(
    input: Parameters<GatewayUsageRuntimeStateStore['reserve']>[0],
  ): ReturnType<GatewayUsageRuntimeStateStore['reserve']> {
    if (input.policies.length === 0) {
      return { ok: true, reservations: [], decisions: [] };
    }
    const organizationIds = new Set(input.policies.map((policy) => policy.organizationId));
    if (organizationIds.size !== 1) {
      throw new Error('gateway usage admission policies must belong to one organization');
    }
    return this.call(
      gatewayUsageRuntimeStateKey({ organizationId: input.policies[0]!.organizationId }),
      {
        op: 'reserve',
        input,
      },
    );
  }

  async settle(input: Parameters<GatewayUsageRuntimeStateStore['settle']>[0]): Promise<void> {
    await Promise.all(
      reservationsByRuntimeState(input.reservations).map(([runtimeStateKey, reservations]) =>
        this.call(runtimeStateKey, { op: 'settle', input: { ...input, reservations } }),
      ),
    );
  }

  async cancel(input: Parameters<GatewayUsageRuntimeStateStore['cancel']>[0]): Promise<void> {
    await Promise.all(
      reservationsByRuntimeState(input.reservations).map(([runtimeStateKey, reservations]) =>
        this.call(runtimeStateKey, { op: 'cancel', input: { ...input, reservations } }),
      ),
    );
  }

  async releaseStaleReservations(): Promise<{ cancelled: number; releasedValue: number }> {
    return { cancelled: 0, releasedValue: 0 };
  }

  private async call<T extends GatewayUsageRuntimeStateRequest>(
    runtimeStateKey: string,
    request: T,
  ): Promise<GatewayUsageRuntimeStateResponse<T>> {
    return (await this.actors.dispatch(
      runtimeStateKey,
      request,
    )) as GatewayUsageRuntimeStateResponse<T>;
  }
}

export interface ResolveGatewayUsageWindowInput {
  windowPolicy: GatewayUsageWindowPolicy;
  customWindowSeconds?: number | null;
  nowMs: number;
}

export function resolveGatewayUsageWindow(input: ResolveGatewayUsageWindowInput): {
  windowStartMs: number;
  windowEndMs: number | null;
} {
  if (input.windowPolicy === 'lifetime') return { windowStartMs: 0, windowEndMs: null };
  if (input.windowPolicy === 'custom') {
    const seconds = input.customWindowSeconds;
    if (!Number.isInteger(seconds) || !seconds || seconds <= 0) {
      throw new Error('customWindowSeconds must be a positive integer for custom usage windows');
    }
    const durationMs = seconds * 1000;
    const windowStartMs = Math.floor(input.nowMs / durationMs) * durationMs;
    return { windowStartMs, windowEndMs: windowStartMs + durationMs };
  }

  const date = new Date(input.nowMs);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hour = date.getUTCHours();
  const minute = date.getUTCMinutes();
  switch (input.windowPolicy) {
    case 'minute': {
      const start = Date.UTC(year, month, day, hour, minute);
      return { windowStartMs: start, windowEndMs: start + 60 * 1000 };
    }
    case 'hour': {
      const start = Date.UTC(year, month, day, hour);
      return { windowStartMs: start, windowEndMs: Date.UTC(year, month, day, hour + 1) };
    }
    case 'day': {
      const start = Date.UTC(year, month, day);
      return { windowStartMs: start, windowEndMs: Date.UTC(year, month, day + 1) };
    }
    case 'week': {
      const start = startOfIsoWeekUtc(date);
      return { windowStartMs: start, windowEndMs: start + 7 * 24 * 60 * 60 * 1000 };
    }
    case 'month':
      return { windowStartMs: Date.UTC(year, month, 1), windowEndMs: Date.UTC(year, month + 1, 1) };
    case 'quarter': {
      const quarterMonth = Math.floor(month / 3) * 3;
      return {
        windowStartMs: Date.UTC(year, quarterMonth, 1),
        windowEndMs: Date.UTC(year, quarterMonth + 3, 1),
      };
    }
    case 'year':
      return { windowStartMs: Date.UTC(year, 0, 1), windowEndMs: Date.UTC(year + 1, 0, 1) };
  }
}

export const DEFAULT_GATEWAY_MAX_TOKENS_ESTIMATE = 4096;

export function estimateGatewayRequestTokens(input: {
  requestBodyText: string;
  body?: Record<string, unknown> | null;
  maxTokensEstimate?: number;
  outputFloor?: number;
}): number {
  const body = input.body !== undefined ? input.body : parseJsonRecord(input.requestBodyText);
  const explicitOutput =
    integerValue(body?.['max_tokens']) ?? integerValue(body?.['max_completion_tokens']);
  const serializedInput = inputTextForTokenEstimate(body, input.requestBodyText);
  const estimatedInputTokens = Math.ceil(serializedInput.length / 4);
  const estimatedOutputTokens =
    explicitOutput ??
    Math.max(
      input.outputFloor ?? 0,
      input.maxTokensEstimate ?? DEFAULT_GATEWAY_MAX_TOKENS_ESTIMATE,
    );
  return Math.max(1, estimatedInputTokens + estimatedOutputTokens);
}

function inputTextForTokenEstimate(body: Record<string, unknown> | null, fallback: string): string {
  if (!body) return fallback;
  const input = body['input'] ?? body['messages'] ?? body['prompt'];
  if (input === undefined || input === null) return fallback;
  if (typeof input === 'string') return input;
  try {
    return JSON.stringify(input);
  } catch {
    return fallback;
  }
}

function integerValue(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  return value;
}

function startOfIsoWeekUtc(date: Date): number {
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const day = date.getUTCDay() || 7;
  return start - (day - 1) * 24 * 60 * 60 * 1000;
}

function windowKey(policyId: string, windowStart: number): string {
  return `${policyId}:${windowStart}`;
}

function policiesByRuntimeState(
  policies: readonly GatewayUsagePolicy[],
  nowMs: number,
): Map<string, GatewayUsagePolicy[]> {
  const out = new Map<string, GatewayUsagePolicy[]>();
  for (const policy of policies) {
    const key = runtimeStateKeyForPolicy(policy, nowMs);
    const bucket = out.get(key);
    if (bucket) bucket.push(policy);
    else out.set(key, [policy]);
  }
  return out;
}

function reservationsByRuntimeState(
  reservations: readonly GatewayUsageReservation[],
): Array<[string, GatewayUsageReservation[]]> {
  const out = new Map<string, GatewayUsageReservation[]>();
  for (const reservation of reservations) {
    const bucket = out.get(reservation.runtimeStateKey);
    if (bucket) bucket.push(reservation);
    else out.set(reservation.runtimeStateKey, [reservation]);
  }
  return [...out.entries()];
}

function runtimeStateKeyForPolicy(policy: GatewayUsagePolicy, _nowMs: number): string {
  return gatewayUsageRuntimeStateKey({ organizationId: policy.organizationId });
}

export function gatewayUsageRuntimeStateKey(input: { organizationId: string }): string {
  return `gateway-usage:${input.organizationId}`;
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
