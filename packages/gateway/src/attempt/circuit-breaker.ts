import type { GatewayFallbackStatusRange } from './fallback-policy.js';

export interface GatewayCircuitBreakerPolicy {
  enabled: boolean;
  /** Consecutive failures before the breaker opens for this target. */
  failureThreshold?: number;
  /** Status codes counted as failures (defaults to fallback-style 429 + 5xx). */
  statusCodes?: number[];
  statusRanges?: GatewayFallbackStatusRange[];
  /** Count network errors as failures (default true). */
  networkErrors?: boolean;
  /** How long the breaker stays open before allowing a half-open probe, in ms. */
  openStateDurationMs?: number;
}

export type GatewayCircuitStatus = 'closed' | 'open' | 'half_open';

export interface GatewayCircuitState {
  status: GatewayCircuitStatus;
  consecutiveFailures: number;
  openedAtMs: number | null;
  updatedAtMs: number;
}

/**
 * Cross-request storage for per-target circuit breaker state. Implementations
 * are injected by the deployment layer; a process-local in-memory store is
 * sufficient for single-instance deployments, while multi-instance deployments
 * can back this with a shared store.
 */
export interface CircuitBreakerStore {
  get(key: string): Promise<GatewayCircuitState | null>;
  set(key: string, state: GatewayCircuitState): Promise<void>;
}

/** Process-local circuit breaker storage. */
export class InMemoryCircuitBreakerStore implements CircuitBreakerStore {
  private readonly states = new Map<string, GatewayCircuitState>();

  async get(key: string): Promise<GatewayCircuitState | null> {
    return this.states.get(key) ?? null;
  }

  async set(key: string, state: GatewayCircuitState): Promise<void> {
    this.states.set(key, state);
  }
}

export interface NormalizedGatewayCircuitBreakerPolicy {
  enabled: boolean;
  failureThreshold: number;
  statusCodes: number[];
  statusRanges: Array<{ from: number; to: number }>;
  networkErrors: boolean;
  openStateDurationMs: number;
}

export function normalizedCircuitBreakerPolicy(
  policy: GatewayCircuitBreakerPolicy | undefined,
): NormalizedGatewayCircuitBreakerPolicy {
  return {
    enabled: policy?.enabled ?? false,
    failureThreshold: policy?.failureThreshold ?? 5,
    statusCodes: policy?.statusCodes ?? [429],
    statusRanges: policy?.statusRanges ?? [{ from: 500, to: 599 }],
    networkErrors: policy?.networkErrors ?? true,
    openStateDurationMs: policy?.openStateDurationMs ?? 30_000,
  };
}

/**
 * Applies a circuit breaker policy over an injected {@link CircuitBreakerStore}.
 * A target opens after `failureThreshold` consecutive counted failures, stays
 * open for `openStateDurationMs`, then allows a single half-open probe whose
 * outcome either closes or re-opens the breaker.
 */
export class GatewayCircuitBreaker {
  constructor(
    private readonly store: CircuitBreakerStore,
    private readonly now: () => number,
  ) {}

  /** Returns false when the target's breaker is open and not yet ready to probe. */
  async shouldAttempt(
    key: string,
    policy: GatewayCircuitBreakerPolicy | undefined,
  ): Promise<boolean> {
    const normalized = normalizedCircuitBreakerPolicy(policy);
    if (!normalized.enabled) return true;
    const state = await this.store.get(key);
    if (!state || state.status === 'closed') return true;
    if (state.status === 'open') {
      const elapsed = this.now() - (state.openedAtMs ?? 0);
      if (elapsed < normalized.openStateDurationMs) return false;
      await this.store.set(key, {
        ...state,
        status: 'half_open',
        updatedAtMs: this.now(),
      });
      return true;
    }
    return true;
  }

  async recordSuccess(key: string, policy: GatewayCircuitBreakerPolicy | undefined): Promise<void> {
    if (!normalizedCircuitBreakerPolicy(policy).enabled) return;
    await this.store.set(key, {
      status: 'closed',
      consecutiveFailures: 0,
      openedAtMs: null,
      updatedAtMs: this.now(),
    });
  }

  async recordFailure(key: string, policy: GatewayCircuitBreakerPolicy | undefined): Promise<void> {
    const normalized = normalizedCircuitBreakerPolicy(policy);
    if (!normalized.enabled) return;
    const state = await this.store.get(key);
    const consecutiveFailures = (state?.consecutiveFailures ?? 0) + 1;
    if (state?.status === 'half_open' || consecutiveFailures >= normalized.failureThreshold) {
      await this.store.set(key, {
        status: 'open',
        consecutiveFailures,
        openedAtMs: this.now(),
        updatedAtMs: this.now(),
      });
      return;
    }
    await this.store.set(key, {
      status: 'closed',
      consecutiveFailures,
      openedAtMs: null,
      updatedAtMs: this.now(),
    });
  }

  /** Whether a given attempt outcome counts as a failure for breaker purposes. */
  countsAsFailure(
    policy: GatewayCircuitBreakerPolicy | undefined,
    outcome: { status?: number; networkError?: boolean },
  ): boolean {
    const normalized = normalizedCircuitBreakerPolicy(policy);
    if (!normalized.enabled) return false;
    if (outcome.networkError) return normalized.networkErrors;
    if (outcome.status === undefined) return false;
    if (normalized.statusCodes.includes(outcome.status)) return true;
    return normalized.statusRanges.some(
      (range) => outcome.status! >= range.from && outcome.status! <= range.to,
    );
  }
}
