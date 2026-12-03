import type { GatewayErrorClassification } from '../attempt/error-classification.js';
import type { RuntimeKeyedActor, RuntimeKeyedActorNamespace } from '../usage/keyed-actor.js';

export type GatewayTargetAvailability =
  | 'available'
  | 'rate_limited'
  | 'exhausted'
  | 'invalid'
  | 'quarantined';

export type GatewayTargetHealthStatus = 'unknown' | 'healthy' | 'degraded' | 'unhealthy';

export interface GatewayTargetStateEntityRef {
  organizationId: string;
  projectId: string;
  provider: string;
  targetId: string;
  credentialId?: string | null;
  targetUpdatedAt?: number | null;
  credentialUpdatedAt?: number | null;
}

export interface GatewayTargetStateSnapshot extends GatewayTargetStateEntityRef {
  availability: GatewayTargetAvailability;
  reason: string | null;
  unavailableUntilMs: number | null;
  consecutiveFailures: number;
  lastStatus: number | null;
  lastErrorType: string | null;
  lastFailureAtMs: number | null;
  lastSuccessAtMs: number | null;
  inFlight: number;
  latencyEwmaMs: number | null;
  ttftEwmaMs: number | null;
  successEwma: number | null;
  healthStatus: GatewayTargetHealthStatus;
  lastHealthCheckAtMs: number | null;
  cooldownUntilMs: number | null;
  updatedAtMs: number;
}

export interface GatewayTargetAttemptDecision {
  allowed: boolean;
  availability: GatewayTargetAvailability;
  reason: string | null;
  unavailableUntilMs: number | null;
  snapshot: GatewayTargetStateSnapshot | null;
}

export interface GatewayTargetAttemptOutcome extends GatewayTargetStateEntityRef {
  status?: number;
  errorType?: string | null;
  errorClassification?: GatewayErrorClassification | null;
  networkError?: boolean;
  retryAfterMs?: number | null;
  latencyMs?: number | null;
  ttftMs?: number | null;
  nowMs: number;
}

export interface GatewayTargetStateStore {
  shouldAttempt(
    input: GatewayTargetStateEntityRef & { nowMs: number },
  ): Promise<GatewayTargetAttemptDecision>;
  recordAttemptStart(
    input: GatewayTargetStateEntityRef & { nowMs: number },
  ): Promise<GatewayTargetStateSnapshot>;
  recordAttemptOutcome(
    input: GatewayTargetAttemptOutcome,
  ): Promise<GatewayTargetStateSnapshot | null>;
  clear(input: GatewayTargetStateEntityRef & { nowMs: number }): Promise<void>;
}

export type GatewayTargetStateRequest =
  | { op: 'shouldAttempt'; input: Parameters<GatewayTargetStateStore['shouldAttempt']>[0] }
  | {
      op: 'recordAttemptStart';
      input: Parameters<GatewayTargetStateStore['recordAttemptStart']>[0];
    }
  | {
      op: 'recordAttemptOutcome';
      input: Parameters<GatewayTargetStateStore['recordAttemptOutcome']>[0];
    }
  | { op: 'clear'; input: Parameters<GatewayTargetStateStore['clear']>[0] };

export type GatewayTargetStateResponse<T extends GatewayTargetStateRequest> = T extends {
  op: 'shouldAttempt';
}
  ? Awaited<ReturnType<GatewayTargetStateStore['shouldAttempt']>>
  : T extends { op: 'recordAttemptStart' }
    ? Awaited<ReturnType<GatewayTargetStateStore['recordAttemptStart']>>
    : T extends { op: 'recordAttemptOutcome' }
      ? Awaited<ReturnType<GatewayTargetStateStore['recordAttemptOutcome']>>
      : null;

const RATE_LIMIT_TTL_MS = 60_000;
const EXHAUSTED_TTL_MS = 5 * 60_000;
const INVALID_TTL_MS = 60 * 60_000;
const QUARANTINE_TTL_MS = 30_000;
const QUARANTINE_FAILURE_THRESHOLD = 5;
const EWMA_ALPHA = 0.2;

export class InMemoryGatewayTargetStateStore implements GatewayTargetStateStore {
  private readonly states = new Map<string, GatewayTargetStateSnapshot>();

  snapshot(): GatewayTargetStateSnapshot[] {
    return [...this.states.values()].map((state) => ({ ...state }));
  }

  async shouldAttempt(
    input: GatewayTargetStateEntityRef & { nowMs: number },
  ): Promise<GatewayTargetAttemptDecision> {
    const snapshot = this.activeSnapshot(input);
    if (!snapshot) return availableDecision(null);
    if (snapshot.availability === 'available') return availableDecision(snapshot);
    return {
      allowed: false,
      availability: snapshot.availability,
      reason: snapshot.reason,
      unavailableUntilMs: snapshot.unavailableUntilMs,
      snapshot,
    };
  }

  async recordAttemptStart(
    input: GatewayTargetStateEntityRef & { nowMs: number },
  ): Promise<GatewayTargetStateSnapshot> {
    const stateInput = { ...input, credentialId: null };
    const previous = this.activeSnapshot(stateInput);
    return this.writeSnapshot(stateInput, {
      availability: 'available',
      reason: previous?.reason ?? null,
      unavailableUntilMs: null,
      consecutiveFailures: previous?.consecutiveFailures ?? 0,
      lastStatus: previous?.lastStatus ?? null,
      lastErrorType: previous?.lastErrorType ?? null,
      lastFailureAtMs: previous?.lastFailureAtMs ?? null,
      lastSuccessAtMs: previous?.lastSuccessAtMs ?? null,
      inFlight: Math.max(0, previous?.inFlight ?? 0) + 1,
      latencyEwmaMs: previous?.latencyEwmaMs ?? null,
      ttftEwmaMs: previous?.ttftEwmaMs ?? null,
      successEwma: previous?.successEwma ?? null,
      healthStatus: previous?.healthStatus ?? 'unknown',
      lastHealthCheckAtMs: previous?.lastHealthCheckAtMs ?? null,
      cooldownUntilMs: null,
      updatedAtMs: input.nowMs,
    });
  }

  async recordAttemptOutcome(
    input: GatewayTargetAttemptOutcome,
  ): Promise<GatewayTargetStateSnapshot | null> {
    const classification = classifyOutcome(input);
    if (classification.scope === 'credential' && input.credentialId) {
      this.recordTargetScopedMetric(input, classification);
    }
    const stateInput =
      classification.scope === 'credential' && input.credentialId
        ? input
        : { ...input, credentialId: null };
    const previous = this.activeSnapshot({ ...stateInput, nowMs: input.nowMs });
    const metrics = nextRuntimeMetrics(
      previous,
      input,
      classification.availability,
      classification.availability === 'available' ? null : input.nowMs + classification.ttlMs,
    );

    if (classification.availability === 'available') {
      this.states.delete(entityKey(input));
      this.states.delete(entityKey({ ...input, credentialId: null }));
      return this.writeSnapshot(stateInput, {
        availability: 'available',
        reason: null,
        unavailableUntilMs: null,
        consecutiveFailures: 0,
        lastStatus: input.status ?? null,
        lastErrorType: input.errorType ?? null,
        lastFailureAtMs: previous?.lastFailureAtMs ?? null,
        lastSuccessAtMs: input.nowMs,
        ...metrics,
        updatedAtMs: input.nowMs,
      });
    }

    const consecutiveFailures =
      classification.availability === 'quarantined'
        ? (previous?.consecutiveFailures ?? 0) + 1
        : (previous?.consecutiveFailures ?? 0);
    if (
      classification.availability === 'quarantined' &&
      consecutiveFailures < QUARANTINE_FAILURE_THRESHOLD
    ) {
      const observed = this.writeSnapshot(stateInput, {
        availability: 'available',
        reason: classification.reason,
        unavailableUntilMs: null,
        consecutiveFailures,
        lastStatus: input.status ?? null,
        lastErrorType: input.errorType ?? null,
        lastFailureAtMs: input.nowMs,
        lastSuccessAtMs: previous?.lastSuccessAtMs ?? null,
        ...metrics,
        updatedAtMs: input.nowMs,
      });
      return observed;
    }
    return this.writeSnapshot(stateInput, {
      availability: classification.availability,
      reason: classification.reason,
      unavailableUntilMs: input.nowMs + classification.ttlMs,
      consecutiveFailures,
      lastStatus: input.status ?? null,
      lastErrorType: input.errorType ?? null,
      lastFailureAtMs: input.nowMs,
      lastSuccessAtMs: previous?.lastSuccessAtMs ?? null,
      ...metrics,
      updatedAtMs: input.nowMs,
    });
  }

  private recordTargetScopedMetric(
    input: GatewayTargetAttemptOutcome,
    classification: ReturnType<typeof classifyOutcome>,
  ): void {
    const stateInput = { ...input, credentialId: null };
    const previous = this.activeSnapshot({ ...stateInput, nowMs: input.nowMs });
    const metrics = nextRuntimeMetrics(previous, input, 'available', null);
    this.writeSnapshot(stateInput, {
      availability: 'available',
      reason: classification.reason,
      unavailableUntilMs: null,
      consecutiveFailures: previous?.consecutiveFailures ?? 0,
      lastStatus: input.status ?? null,
      lastErrorType: input.errorType ?? null,
      lastFailureAtMs: input.nowMs,
      lastSuccessAtMs: previous?.lastSuccessAtMs ?? null,
      ...metrics,
      updatedAtMs: input.nowMs,
    });
  }

  async clear(input: GatewayTargetStateEntityRef & { nowMs: number }): Promise<void> {
    void input.nowMs;
    this.states.delete(entityKey(input));
  }

  private activeSnapshot(
    input: GatewayTargetStateEntityRef & { nowMs: number },
  ): GatewayTargetStateSnapshot | null {
    const targetState = this.readActiveSnapshot(
      { ...input, credentialId: null },
      entityKey({ ...input, credentialId: null }),
    );
    if (targetState && targetState.availability !== 'available') return targetState;
    const credentialState = input.credentialId
      ? this.readActiveSnapshot(input, entityKey(input))
      : null;
    if (credentialState) return credentialState;
    return targetState;
  }

  private readActiveSnapshot(
    input: GatewayTargetStateEntityRef & { nowMs: number },
    key: string,
  ): GatewayTargetStateSnapshot | null {
    const state = this.states.get(key);
    if (!state) return null;
    if (isConfigNewer(input, state) || isExpired(input.nowMs, state)) {
      this.states.delete(key);
      return null;
    }
    return { ...state };
  }

  private writeSnapshot(
    input: GatewayTargetStateEntityRef & { nowMs: number },
    state: Omit<GatewayTargetStateSnapshot, keyof GatewayTargetStateEntityRef>,
  ): GatewayTargetStateSnapshot {
    const snapshot: GatewayTargetStateSnapshot = {
      organizationId: input.organizationId,
      projectId: input.projectId,
      provider: input.provider,
      targetId: input.targetId,
      credentialId: input.credentialId ?? null,
      targetUpdatedAt: input.targetUpdatedAt ?? null,
      credentialUpdatedAt: input.credentialUpdatedAt ?? null,
      ...state,
    };
    this.states.set(entityKey(snapshot), snapshot);
    return { ...snapshot };
  }
}

export class GatewayTargetStateActor implements RuntimeKeyedActor<
  GatewayTargetStateRequest,
  unknown
> {
  constructor(private readonly store: GatewayTargetStateStore) {}

  async handle(request: GatewayTargetStateRequest): Promise<unknown> {
    if (request.op === 'shouldAttempt') return this.store.shouldAttempt(request.input);
    if (request.op === 'recordAttemptStart') {
      return this.store.recordAttemptStart(request.input);
    }
    if (request.op === 'recordAttemptOutcome') {
      return this.store.recordAttemptOutcome(request.input);
    }
    if (request.op === 'clear') {
      await this.store.clear(request.input);
      return null;
    }
    throw new Error('unknown gateway target state operation');
  }
}

export class ActorGatewayTargetStateStore implements GatewayTargetStateStore {
  constructor(
    private readonly actors: RuntimeKeyedActorNamespace<GatewayTargetStateRequest, unknown>,
  ) {}

  shouldAttempt(input: Parameters<GatewayTargetStateStore['shouldAttempt']>[0]) {
    return this.call(input, { op: 'shouldAttempt', input });
  }

  recordAttemptStart(input: Parameters<GatewayTargetStateStore['recordAttemptStart']>[0]) {
    return this.call(input, { op: 'recordAttemptStart', input });
  }

  recordAttemptOutcome(input: Parameters<GatewayTargetStateStore['recordAttemptOutcome']>[0]) {
    return this.call(input, { op: 'recordAttemptOutcome', input });
  }

  async clear(input: Parameters<GatewayTargetStateStore['clear']>[0]): Promise<void> {
    await this.call(input, { op: 'clear', input });
  }

  private async call<T extends GatewayTargetStateRequest>(
    input: GatewayTargetStateEntityRef,
    request: T,
  ): Promise<GatewayTargetStateResponse<T>> {
    return (await this.actors.dispatch(gatewayTargetStateActorKey(input), request)) as
      | GatewayTargetStateResponse<T>
      | Promise<GatewayTargetStateResponse<T>>;
  }
}

export function gatewayTargetStateActorKey(input: GatewayTargetStateEntityRef): string {
  return `gateway-target:${input.organizationId}:${input.projectId}:${input.targetId}`;
}

function availableDecision(
  snapshot: GatewayTargetStateSnapshot | null,
): GatewayTargetAttemptDecision {
  return {
    allowed: true,
    availability: 'available',
    reason: null,
    unavailableUntilMs: null,
    snapshot,
  };
}

function entityKey(input: GatewayTargetStateEntityRef): string {
  return `${input.organizationId}:${input.projectId}:${input.targetId}:${input.credentialId ?? '-'}`;
}

function isExpired(nowMs: number, state: GatewayTargetStateSnapshot): boolean {
  return state.unavailableUntilMs !== null && state.unavailableUntilMs <= nowMs;
}

function isConfigNewer(
  input: GatewayTargetStateEntityRef,
  state: GatewayTargetStateSnapshot,
): boolean {
  return (
    newer(input.targetUpdatedAt, state.targetUpdatedAt) ||
    newer(input.credentialUpdatedAt, state.credentialUpdatedAt)
  );
}

function newer(current: number | null | undefined, stored: number | null | undefined): boolean {
  return typeof current === 'number' && typeof stored === 'number' && current > stored;
}

function nextRuntimeMetrics(
  previous: GatewayTargetStateSnapshot | null,
  input: GatewayTargetAttemptOutcome,
  availability: GatewayTargetAvailability,
  cooldownUntilMs: number | null,
): Pick<
  GatewayTargetStateSnapshot,
  | 'inFlight'
  | 'latencyEwmaMs'
  | 'ttftEwmaMs'
  | 'successEwma'
  | 'healthStatus'
  | 'lastHealthCheckAtMs'
  | 'cooldownUntilMs'
> {
  const success = availability === 'available';
  const successEwma = nextEwma(previous?.successEwma ?? null, success ? 1 : 0);
  return {
    inFlight: Math.max(0, (previous?.inFlight ?? 0) - 1),
    latencyEwmaMs: nextEwma(previous?.latencyEwmaMs ?? null, input.latencyMs ?? null),
    ttftEwmaMs: nextEwma(previous?.ttftEwmaMs ?? null, input.ttftMs ?? null),
    successEwma,
    healthStatus: healthStatusFor(availability, successEwma),
    lastHealthCheckAtMs: input.nowMs,
    cooldownUntilMs,
  };
}

function nextEwma(previous: number | null, value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return previous;
  if (previous === null || !Number.isFinite(previous)) return value;
  return previous * (1 - EWMA_ALPHA) + value * EWMA_ALPHA;
}

function healthStatusFor(
  availability: GatewayTargetAvailability,
  successEwma: number | null,
): GatewayTargetHealthStatus {
  if (
    availability === 'invalid' ||
    availability === 'exhausted' ||
    availability === 'quarantined'
  ) {
    return 'unhealthy';
  }
  if (availability === 'rate_limited') return 'degraded';
  if (successEwma === null) return 'unknown';
  if (successEwma >= 0.9) return 'healthy';
  if (successEwma >= 0.5) return 'degraded';
  return 'unhealthy';
}

function classifyOutcome(input: GatewayTargetAttemptOutcome): {
  availability: GatewayTargetAvailability;
  reason: string | null;
  ttlMs: number;
  scope: 'target' | 'credential';
} {
  if (input.errorClassification) return classifyStructuredOutcome(input.errorClassification);
  if (input.status !== undefined && input.status >= 200 && input.status < 400) {
    return { availability: 'available', reason: null, ttlMs: 0, scope: 'target' };
  }
  if (input.status === 401 || input.status === 403) {
    return {
      availability: 'invalid',
      reason: input.errorType ?? `http_${input.status}`,
      ttlMs: INVALID_TTL_MS,
      scope: 'credential',
    };
  }
  if (input.status === 429) {
    return {
      availability: 'rate_limited',
      reason: input.errorType ?? 'rate_limited',
      ttlMs: input.retryAfterMs ?? RATE_LIMIT_TTL_MS,
      scope: 'credential',
    };
  }
  if (input.status === 402 || quotaError(input.errorType)) {
    return {
      availability: 'exhausted',
      reason: input.errorType ?? `http_${input.status ?? 'quota'}`,
      ttlMs: EXHAUSTED_TTL_MS,
      scope: 'credential',
    };
  }
  if (input.networkError || (input.status !== undefined && input.status >= 500)) {
    return {
      availability: 'quarantined',
      reason: input.errorType ?? (input.networkError ? 'network_error' : `http_${input.status}`),
      ttlMs: QUARANTINE_TTL_MS,
      scope: 'target',
    };
  }
  return { availability: 'available', reason: null, ttlMs: 0, scope: 'target' };
}

function classifyStructuredOutcome(classification: GatewayErrorClassification): {
  availability: GatewayTargetAvailability;
  reason: string | null;
  ttlMs: number;
  scope: 'target' | 'credential';
} {
  if (!classification.targetAvailability) {
    return {
      availability: 'available',
      reason: null,
      ttlMs: 0,
      scope: 'target',
    };
  }
  return {
    availability: classification.targetAvailability,
    reason: classification.code,
    ttlMs: classification.ttlMs ?? ttlForAvailability(classification.targetAvailability),
    scope: classification.targetScope === 'credential' ? 'credential' : 'target',
  };
}

function ttlForAvailability(availability: GatewayTargetAvailability): number {
  if (availability === 'rate_limited') return RATE_LIMIT_TTL_MS;
  if (availability === 'exhausted') return EXHAUSTED_TTL_MS;
  if (availability === 'invalid') return INVALID_TTL_MS;
  if (availability === 'quarantined') return QUARANTINE_TTL_MS;
  return 0;
}

function quotaError(errorType: string | null | undefined): boolean {
  if (!errorType) return false;
  const normalized = errorType.toLowerCase();
  return (
    normalized.includes('quota') ||
    normalized.includes('insufficient') ||
    normalized.includes('billing') ||
    normalized.includes('exhausted')
  );
}
