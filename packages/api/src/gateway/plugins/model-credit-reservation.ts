import { actorApiKeyId, actorUserId } from '@provon/auth/request-context';
import type {
  GatewayPipelineContext,
  GatewayAttemptPipelineContext,
  GatewayPlugin,
} from '@provon/gateway/request/pipeline';
import type { NormalizedTokenUsage, GatewayModelUsageHook } from '@provon/gateway/usage/types';

/**
 * Neutral model-credit reservation plugin for the Gateway request pipeline.
 *
 * One admitted external request owns one reservation; inference adds a request
 * hold on the same reservation; completion settles the reported usage or marks
 * the reservation pending for later catch-up. The plugin owns no balance,
 * allowance, price weights, or billability classification: whether a target is
 * billable is expressed solely by the hold amount from an injected neutral
 * pricing projection (zero = non-billable, e.g. BYOK), and every debit/denial
 * decision belongs to the injected usage hook (community: permissive zero
 * settlement; private deployment: balance/allowance composition).
 */

export interface ModelCreditReservationModelInput {
  provider: string;
  model: string;
}

/**
 * Neutral hold projection passed to the usage hook. Amounts are whole USD nanos
 * (Model credits); `priceVersion` semantics are defined by the hook implementation;
 * the plugin only forwards them verbatim.
 */
export interface ModelCreditReservationHoldEstimate {
  maximumModelCostNanos: number;
  priceVersion: string;
  /** Opaque rate snapshot pinned at reserve time (required when hold > 0). */
  rateSnapshot?: unknown;
}

/**
 * Request-level inference hold. `rateSnapshot` is the opaque, rate-versioned
 * price table pinned at reserve time; the hook stores it and applies it at settle
 * so later price changes never re-rate an in-flight call.
 */
export interface ModelCreditReservationRequestHold {
  holdNanos: number;
  rateSnapshot: unknown;
}

export interface ModelCreditReservationPricing {
  /** Hold estimate for the initial request reservation. */
  reserveHold(input: ModelCreditReservationModelInput): ModelCreditReservationHoldEstimate;
  /** Additional hold for the inference (request-level) reservation. */
  requestHoldModelCostNanos(
    input: ModelCreditReservationModelInput,
  ): ModelCreditReservationRequestHold;
}

/** Community default: no hold, no price version. Private composition replaces it. */
export const noHoldModelCreditReservationPricing: ModelCreditReservationPricing = {
  reserveHold: () => ({ maximumModelCostNanos: 0, priceVersion: '' }),
  requestHoldModelCostNanos: () => ({ holdNanos: 0, rateSnapshot: null }),
};

export interface ModelCreditReservationPluginDeps {
  usageHook: GatewayModelUsageHook;
  now: () => number;
  pricing?: ModelCreditReservationPricing;
  /**
   * Open the gateway-event reservation for every external request and finish it
   * at request completion. Defaults to true; the event fact carries the stable
   * request id as its source id.
   */
  holdGatewayEvents?: boolean;
}

const STATE_KEY = 'provon.model-credit-reservation';

interface ModelCreditReservationState {
  reservationId: string;
  organizationId: string;
  projectId: string;
  priceVersion: string;
  /**
   * Model the inference hold was placed for, or null when the pricing
   * projection placed no hold (BYOK, or the community zero-hold default);
   * null reservations never start or settle model credits. A reservation
   * carries at most one inference hold and the wallet makes a repeated
   * (reservation, model, amount) reserve idempotent, so this is only an
   * in-process guard against a duplicate hold RPC between upstream selection
   * and the first dispatch attempt — the wallet, not this field, is the
   * authority.
   */
  heldModel: string | null;
  started: boolean;
  modelCreditsSettled: boolean;
  eventFinished: boolean;
  pending: boolean;
}

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

/**
 * Pricing implementations may throw a typed configuration error
 * (`{ status, code }`); the plugin converts it into a safe public response
 * instead of letting it bubble as a generic 500 with internal strings.
 */
function toPricingResponse(err: unknown): Response | null {
  if (
    typeof err === 'object' &&
    err !== null &&
    typeof (err as { status?: unknown }).status === 'number' &&
    typeof (err as { code?: unknown }).code === 'string'
  ) {
    const { status, code } = err as { status: number; code: string };
    return jsonError(status, code, 'Model pricing is not configured for this request.');
  }
  return null;
}

export function createModelCreditReservationPlugin(
  deps: ModelCreditReservationPluginDeps,
): GatewayPlugin {
  const pricing = deps.pricing ?? noHoldModelCreditReservationPricing;
  const holdEvents = deps.holdGatewayEvents !== false;

  async function reserve(ctx: GatewayPipelineContext, model: string): Promise<void> {
    if (ctx.state.has(STATE_KEY) || !ctx.requestContext) return;
    const { organizationId, projectId, actor } = ctx.requestContext;
    const keyId = actorApiKeyId(actor) ?? actorUserId(actor) ?? '';
    const provider = ctx.attempts[0]?.provider ?? '';
    let estimate: ModelCreditReservationHoldEstimate;
    let requestHold: ModelCreditReservationRequestHold | null;
    try {
      estimate = pricing.reserveHold({ provider, model });
      requestHold = holdEvents ? null : pricing.requestHoldModelCostNanos({ provider, model });
    } catch (err) {
      const response = toPricingResponse(err);
      if (response) {
        ctx.response = response;
        return;
      }
      throw err;
    }
    const holdNanos = holdEvents ? estimate.maximumModelCostNanos : requestHold!.holdNanos;
    // The eventless internal-invoke path records neither a Gateway event nor an
    // inference hold when the projection bills nothing (e.g. BYOK): the wallet
    // has nothing to track, so no reservation is opened. The HTTP path always
    // opens one for its Gateway-event hold, even at zero model cost.
    if (!holdEvents && holdNanos === 0) return;
    const result = await deps.usageHook.reserveModelCredits({
      organizationId,
      projectId,
      keyId,
      idempotencyKey: ctx.request.headers.get('Idempotency-Key') ?? crypto.randomUUID(),
      bodyHash: await sha256(`${ctx.request.method}\n${ctx.path}\n${ctx.requestBodyText}`),
      requestedModel:
        ctx.parsedRequest?.metadata.requestModel ?? ctx.attempts[0]?.requestedModel ?? null,
      resolvedModel: resolvedAttemptModel(ctx.attempts[0]),
      provider,
      model,
      maximumModelCostNanos: holdNanos,
      ...(holdEvents
        ? { rateSnapshot: estimate.rateSnapshot }
        : { rateSnapshot: requestHold!.rateSnapshot }),
      // Every admitted external request records its gateway-event fact with the
      // stable request id; the hook decides what (if anything) it bills from it.
      ...(holdEvents ? { gatewayEvent: { sourceId: ctx.requestId } } : {}),
      priceVersion: estimate.priceVersion,
      nowMs: deps.now(),
    });
    if (!result.ok) {
      ctx.response = jsonError(result.status, result.code, result.message);
      return;
    }
    if (result.disposition === 'completed') {
      ctx.response = jsonError(
        409,
        'IDEMPOTENCY_KEY_REPLAYED',
        'This Idempotency-Key already completed; use a new key for a new request.',
      );
      return;
    }
    if (result.disposition !== 'new') {
      ctx.response = jsonError(409, 'REQUEST_IN_PROGRESS', 'This logical request is in progress');
      return;
    }
    ctx.state.set(STATE_KEY, {
      reservationId: result.reservationId,
      organizationId,
      projectId,
      priceVersion: estimate.priceVersion,
      heldModel: result.holdNanos > 0 ? model : null,
      started: false,
      modelCreditsSettled: false,
      eventFinished: !holdEvents,
      pending: false,
    } satisfies ModelCreditReservationState);
  }

  async function prepareInference(ctx: GatewayPipelineContext, model: string): Promise<void> {
    // Phase hooks fall back to '' when no attempt is resolved yet; an unnamed
    // target is never billable and must not collide with a real model's hold.
    if (ctx.response || !model) return;
    await reserve(ctx, model);
    if (ctx.response) return;
    const state = ctx.state.get(STATE_KEY) as ModelCreditReservationState | undefined;
    if (!state) return;
    // The initial reserve already carried the hold for this model; a
    // reservation admits one hold, so this is just a duplicate-RPC guard.
    if (state.heldModel === model) return;
    const provider = ctx.attempts[0]?.provider ?? '';
    let requestHold: ModelCreditReservationRequestHold;
    try {
      requestHold = pricing.requestHoldModelCostNanos({ provider, model });
    } catch (err) {
      const response = toPricingResponse(err);
      if (response) {
        ctx.response = response;
        return;
      }
      throw err;
    }
    // A zero projection means the target is not billable (e.g. BYOK): place no
    // request hold and never start or settle model credits for this request.
    if (requestHold.holdNanos <= 0) return;
    const result = await deps.usageHook.reserveRequestModelCredits({
      organizationId: state.organizationId,
      reservationId: state.reservationId,
      maximumHoldNanos: requestHold.holdNanos,
      rateSnapshot: requestHold.rateSnapshot,
      resolvedModel: resolvedAttemptModel(
        (ctx as GatewayAttemptPipelineContext).attempt ?? ctx.attempts[0],
      ),
      provider,
      model,
    });
    if (!result.ok) {
      ctx.response = jsonError(result.status, result.code, result.message);
      return;
    }
    state.heldModel = model;
  }

  async function settleAttempt(
    ctx: GatewayPipelineContext,
    usage: NormalizedTokenUsage | null,
    status: number,
    responseBody?: unknown,
  ): Promise<void> {
    const state = ctx.state.get(STATE_KEY) as ModelCreditReservationState | undefined;
    if (!state || !state.started || state.modelCreditsSettled) return;
    if (!usage) {
      if (state.pending) return;
      await deps.usageHook.markModelCreditsPending({
        organizationId: state.organizationId,
        reservationId: state.reservationId,
        nowMs: deps.now(),
      });
      state.pending = true;
      return;
    }
    await deps.usageHook.settleModelCredits({
      organizationId: state.organizationId,
      reservationId: state.reservationId,
      usage,
      resolvedModel: resolvedAttemptModel(
        (ctx as GatewayAttemptPipelineContext).attempt ?? ctx.execution?.attempt,
      ),
      priceVersion: state.priceVersion,
      result: { status, responseBody },
      nowMs: deps.now(),
    });
    state.modelCreditsSettled = true;
  }

  return {
    id: 'provon.model-credit-reservation',
    category: 'usage',
    version: 1,
    priority: 500,
    phases: {
      upstream_select: async (ctx) => {
        if (ctx.response) return;
        await prepareInference(
          ctx,
          ctx.attempts[0]?.gatewayModel ?? ctx.attempts[0]?.requestedModel ?? '',
        );
      },
      before_attempt: async (raw) => {
        const ctx = raw as GatewayAttemptPipelineContext;
        await prepareInference(ctx, ctx.attempt?.gatewayModel ?? ctx.attempt?.requestedModel ?? '');
      },
      upstream_dispatch: async (raw) => {
        const ctx = raw as GatewayAttemptPipelineContext;
        const state = ctx.state.get(STATE_KEY) as ModelCreditReservationState | undefined;
        // Only reservations with a placed inference hold are billable.
        if (!state || state.started || ctx.response || state.heldModel === null) return;
        await deps.usageHook.markModelCreditsStarted({
          organizationId: state.organizationId,
          reservationId: state.reservationId,
          nowMs: deps.now(),
        });
        state.started = true;
      },
      after_attempt: async (raw) => {
        const ctx = raw as GatewayAttemptPipelineContext;
        const state = ctx.state.get(STATE_KEY) as ModelCreditReservationState | undefined;
        if (!state) return;
        const succeeded = Boolean(ctx.upstreamResponse?.ok) && !ctx.response;
        if (!succeeded && ctx.shouldFallback && ctx.attemptIndex < ctx.attempts.length - 1) return;
        await settleAttempt(
          ctx,
          ctx.attempt.runtimeUsage ?? null,
          ctx.outcome?.status ?? ctx.upstreamResponse?.status ?? ctx.response?.status ?? 500,
          ctx.attempt.runtimeResponseBody,
        );
      },
      settle: async (ctx) => {
        const state = ctx.state.get(STATE_KEY) as ModelCreditReservationState | undefined;
        if (state?.started && !state.modelCreditsSettled && !ctx.execution) {
          await settleAttempt(ctx, null, ctx.response?.status ?? 500);
        }
      },
      stream_end: async (raw) => {
        const ctx = raw as GatewayAttemptPipelineContext;
        const state = ctx.state.get(STATE_KEY) as ModelCreditReservationState | undefined;
        if (!state) return;
        await settleAttempt(ctx, ctx.attempt.runtimeUsage ?? null, ctx.outcome?.status ?? 200);
      },
      request_complete: async (ctx) => {
        const state = ctx.state.get(STATE_KEY) as ModelCreditReservationState | undefined;
        if (!state) return;
        if (holdEvents && !state.eventFinished) {
          await deps.usageHook.finishGatewayRequest({
            organizationId: state.organizationId,
            reservationId: state.reservationId,
            outcome: ctx.completion ?? 'platform_error',
            nowMs: deps.now(),
          });
          state.eventFinished = true;
          return;
        }
        if (!state.started && !state.modelCreditsSettled) {
          await deps.usageHook.cancelModelCreditsUnstarted({
            organizationId: state.organizationId,
            reservationId: state.reservationId,
            nowMs: deps.now(),
          });
          state.modelCreditsSettled = true;
        }
      },
    },
  };
}

/** Preserve the actual upstream identity, including its provider, without duplicating a prefix. */
function resolvedAttemptModel(
  attempt: GatewayPipelineContext['attempts'][number] | undefined,
): string | null {
  const model = attempt?.upstreamModel ?? attempt?.gatewayModel;
  if (!model || !attempt?.provider) return null;
  const prefix = `${attempt.provider}/`;
  return model.startsWith(prefix) ? model : `${prefix}${model}`;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
