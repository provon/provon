import {
  ActorGatewayTargetStateStore,
  GatewayTargetStateActor,
  type GatewayTargetAttemptOutcome,
  type GatewayTargetAvailability,
  type GatewayTargetHealthStatus,
  type GatewayTargetStateEntityRef,
  type GatewayTargetStateRequest,
  type GatewayTargetStateSnapshot,
  type GatewayTargetStateStore,
} from '@provon/gateway/routing/target-state';
import { DurableObject } from 'cloudflare:workers';
import {
  CloudflareDurableObjectActorNamespace,
  json,
} from '../../platform/durable-object-actor.js';
import type { GatewayEnv } from '../../env.js';

const RATE_LIMIT_TTL_MS = 60_000;
const EXHAUSTED_TTL_MS = 5 * 60_000;
const INVALID_TTL_MS = 60 * 60_000;
const QUARANTINE_TTL_MS = 30_000;
const QUARANTINE_FAILURE_THRESHOLD = 5;
const EWMA_ALPHA = 0.2;

export function createCloudflareGatewayTargetStateStore(
  namespace: DurableObjectNamespace,
): GatewayTargetStateStore {
  return new ActorGatewayTargetStateStore(
    new CloudflareDurableObjectActorNamespace<GatewayTargetStateRequest>(
      namespace,
      'gateway-target-state',
    ),
  );
}

export class GatewayTargetStateDurableObject extends DurableObject<GatewayEnv> {
  private readonly actor: GatewayTargetStateActor;

  constructor(ctx: DurableObjectState, env: GatewayEnv) {
    super(ctx, env);
    this.actor = new GatewayTargetStateActor(
      new DurableObjectGatewayTargetStateStore(this.ctx.storage),
    );
  }

  override async fetch(request: Request): Promise<Response> {
    try {
      const operation = (await request.json()) as GatewayTargetStateRequest;
      return json(await this.actor.handle(operation));
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }
}

class DurableObjectGatewayTargetStateStore implements GatewayTargetStateStore {
  constructor(private readonly storage: DurableObjectStorage) {}

  async shouldAttempt(input: Parameters<GatewayTargetStateStore['shouldAttempt']>[0]) {
    const snapshot = await this.activeSnapshot(input);
    if (!snapshot || snapshot.availability === 'available') {
      return {
        allowed: true,
        availability: 'available' as const,
        reason: null,
        unavailableUntilMs: null,
        snapshot,
      };
    }
    return {
      allowed: false,
      availability: snapshot.availability,
      reason: snapshot.reason,
      unavailableUntilMs: snapshot.unavailableUntilMs,
      snapshot,
    };
  }

  async recordAttemptOutcome(
    input: GatewayTargetAttemptOutcome,
  ): Promise<GatewayTargetStateSnapshot | null> {
    const classification = classifyOutcome(input);
    if (classification.scope === 'credential' && input.credentialId) {
      await this.recordTargetScopedMetric(input, classification);
    }
    const stateInput =
      classification.scope === 'credential' && input.credentialId
        ? input
        : { ...input, credentialId: null };
    const previous = await this.activeSnapshot({ ...stateInput, nowMs: input.nowMs });
    const metrics = nextRuntimeMetrics(
      previous,
      input,
      classification.availability,
      classification.availability === 'available' ? null : input.nowMs + classification.ttlMs,
    );

    if (classification.availability === 'available') {
      await Promise.all([
        this.storage.delete(storageKey(input)),
        this.storage.delete(storageKey({ ...input, credentialId: null })),
      ]);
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
      return this.writeSnapshot(stateInput, {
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

  async recordAttemptStart(
    input: GatewayTargetStateEntityRef & { nowMs: number },
  ): Promise<GatewayTargetStateSnapshot> {
    const stateInput = { ...input, credentialId: null };
    const previous = await this.activeSnapshot(stateInput);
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

  async clear(input: Parameters<GatewayTargetStateStore['clear']>[0]): Promise<void> {
    void input.nowMs;
    await this.storage.delete(storageKey(input));
  }

  private async recordTargetScopedMetric(
    input: GatewayTargetAttemptOutcome,
    classification: ReturnType<typeof classifyOutcome>,
  ): Promise<void> {
    const stateInput = { ...input, credentialId: null };
    const previous = await this.activeSnapshot({ ...stateInput, nowMs: input.nowMs });
    const metrics = nextRuntimeMetrics(previous, input, 'available', null);
    await this.writeSnapshot(stateInput, {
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

  private async activeSnapshot(input: GatewayTargetStateEntityRef & { nowMs: number }) {
    const targetState = await this.readActiveSnapshot(
      { ...input, credentialId: null },
      storageKey({ ...input, credentialId: null }),
    );
    if (targetState && targetState.availability !== 'available') return targetState;
    const credentialState = input.credentialId
      ? await this.readActiveSnapshot(input, storageKey(input))
      : null;
    return credentialState ?? targetState;
  }

  private async readActiveSnapshot(
    input: GatewayTargetStateEntityRef & { nowMs: number },
    key: string,
  ): Promise<GatewayTargetStateSnapshot | null> {
    const state = (await this.storage.get<GatewayTargetStateSnapshot>(key)) ?? null;
    if (!state) return null;
    if (isConfigNewer(input, state) || isExpired(input.nowMs, state)) {
      await this.storage.delete(key);
      return null;
    }
    return completeSnapshot(state);
  }

  private async writeSnapshot(
    input: GatewayTargetStateEntityRef & { nowMs: number },
    state: Omit<GatewayTargetStateSnapshot, keyof GatewayTargetStateEntityRef>,
  ): Promise<GatewayTargetStateSnapshot> {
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
    await this.storage.put(storageKey(snapshot), snapshot);
    return snapshot;
  }
}

function completeSnapshot(state: GatewayTargetStateSnapshot): GatewayTargetStateSnapshot {
  return {
    ...state,
    inFlight: Math.max(0, state.inFlight ?? 0),
    latencyEwmaMs: state.latencyEwmaMs ?? null,
    ttftEwmaMs: state.ttftEwmaMs ?? null,
    successEwma: state.successEwma ?? null,
    healthStatus: state.healthStatus ?? 'unknown',
    lastHealthCheckAtMs: state.lastHealthCheckAtMs ?? null,
    cooldownUntilMs: state.cooldownUntilMs ?? state.unavailableUntilMs ?? null,
  };
}

function storageKey(input: GatewayTargetStateEntityRef): string {
  return `state:${input.organizationId}:${input.projectId}:${input.targetId}:${input.credentialId ?? '-'}`;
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
