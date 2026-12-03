/**
 * Runtime-facing usage shapes consumed by the Gateway runtime.
 *
 * The hook methods drive a commercial model-credit lifecycle (holds and
 * debits are whole USD nanos, priced from provider-reported token counts);
 * wallet balances, plan pools, prepaid credit and entitlements live in the
 * private SaaS repository. The community deployment supplies a permissive
 * no-op implementation.
 */

export interface GatewayUsage {
  inputTokens?: number | null;
  outputTokens?: number | null;
  reasoningOutputTokens?: number | null;
  cacheCreationInputTokens?: number | null;
  cacheReadInputTokens?: number | null;
}

/** Exclusive, segment-normalized token usage reported after an upstream call. */
export interface NormalizedTokenUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
}

export interface GatewayModelCreditReservationRef {
  reservationId: string;
  organizationId: string;
}

export type GatewayModelReserveResult =
  | {
      ok: true;
      disposition: 'new' | 'in_progress' | 'completed';
      reservationId: string;
      /** Whole-USD-nanos hold on this reservation. */
      holdNanos: number;
    }
  | { ok: false; status: number; code: string; message: string };

/** Neutral status projection only; commercial wallet views must not live here. */
export interface GatewayUsageStatus {
  organizationId: string;
}

/**
 * Optional runtime hook the Gateway calls around a model call. Implementations
 * are injected by the deployment; the community assembly uses a permissive no-op.
 * The lifecycle holds and settles model credits (whole USD nanos); the
 * provider-reported token counts arrive in the settle `usage` payload.
 * Commercial debit, wallet balance and plan allowances are layered on privately.
 */
export interface GatewayModelUsageHook {
  getUsageStatus(organizationId: string): Promise<GatewayUsageStatus>;
  reserveModelCredits(input: {
    organizationId: string;
    projectId: string;
    keyId: string;
    idempotencyKey: string;
    bodyHash: string;
    /** Original caller reference; absent when this source has no model metadata. */
    requestedModel?: string | null;
    /** Actual provider/model reference selected for the call. */
    resolvedModel?: string | null;
    provider: string;
    model: string;
    /** Maximum model cost this request may settle, in whole USD nanos. */
    maximumModelCostNanos: number;
    /**
     * Opaque rate snapshot pinned at reserve time; required when
     * `maximumModelCostNanos > 0` and absent for event-only reservations.
     */
    rateSnapshot?: unknown;
    gatewayEvent?: { sourceId: string };
    priceVersion: string;
    nowMs: number;
  }): Promise<GatewayModelReserveResult>;
  reserveRequestModelCredits(input: {
    organizationId: string;
    reservationId: string;
    /** Request-level model hold in whole USD nanos. */
    maximumHoldNanos: number;
    /** Opaque rate snapshot pinned at reserve time; stored and applied at settle. */
    rateSnapshot: unknown;
    /** Actual provider/model reference for the selected inference target. */
    resolvedModel?: string | null;
    provider: string;
    model: string;
  }): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }>;
  finishGatewayRequest(input: {
    organizationId: string;
    reservationId: string;
    outcome: 'completed' | 'platform_error';
    nowMs: number;
  }): Promise<void>;
  /** Starts inference while the Gateway Event remains held until lifecycle completion. */
  markModelCreditsStarted(input: {
    organizationId: string;
    reservationId: string;
    nowMs: number;
  }): Promise<void>;
  settleModelCredits(input: {
    organizationId: string;
    reservationId: string;
    /** Actual provider/model associated with this usage, including a fallback target. */
    resolvedModel?: string | null;
    usage: {
      input: number;
      cacheRead: number;
      cacheWrite: number;
      output: number;
      reasoning: number;
    };
    priceVersion: string;
    result: { status: number; responseBody?: unknown; finishReason?: string };
    nowMs: number;
  }): Promise<number>;
  markModelCreditsPending(input: {
    organizationId: string;
    reservationId: string;
    nowMs: number;
  }): Promise<void>;
  cancelModelCreditsUnstarted(input: {
    organizationId: string;
    reservationId: string;
    nowMs: number;
  }): Promise<void>;
  reconcileModelCreditsDue(input: {
    organizationId: string;
    nowMs: number;
  }): Promise<{ expired: string[] }>;
}
