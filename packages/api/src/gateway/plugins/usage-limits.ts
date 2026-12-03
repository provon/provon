import { guardrailDecisionsOf } from './guardrails/state.js';
import type { GatewayPipelineContext, GatewayPlugin } from '@provon/gateway/request/pipeline';
import { blockingGuardrailDecision } from '@provon/guardrails/decision';
import type {
  GatewayUsageMetric,
  GatewayUsageReservation,
  GatewayUsageViolation,
} from '@provon/gateway/usage/limits';
import {
  cancelGatewayUsageReservations,
  publishGatewayUsageEvent,
  publishGatewayUsageEvents,
  reserveGatewayUsageAdmission,
  settleOrCancelGatewayUsageReservations,
} from '../runtime/admission.js';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { gatewayParsedRequest } from './parsed-request.js';
import { gatewayPricingModels } from './model-pricing.js';
import { requireGatewayRequestContext, setUsageReservations, usageReservations } from './state.js';

export function createGatewayUsageLimitPlugin(input: GatewayServiceRequestInput): GatewayPlugin {
  return {
    id: 'provon.usage-limits',
    category: 'usage',
    version: 1,
    priority: 500,
    phases: {
      settle: async (ctx) => {
        const reservations = usageReservations(ctx);
        if (!reservations.length || ctx.execution?.upstreamUrl) return;
        const block = blockingGuardrailDecision(guardrailDecisionsOf(ctx));
        await cancelGatewayUsageReservations({
          store: input.opts.usageLimitStore,
          reservations,
          reason: block
            ? 'gateway_guardrail_blocked'
            : ctx.attempts.length
              ? 'gateway_request_failed'
              : 'upstream_not_configured',
          nowMs: input.now(),
        });
        setUsageReservations(ctx, []);
      },
      request_transform: async (ctx) => {
        if (blockingGuardrailDecision(guardrailDecisionsOf(ctx))) return;
        const result = await reserveGatewayUsageForMetrics(
          input,
          ctx,
          (metric) => metric === 'requests',
        );
        if (!result.ok) return { kind: 'respond', response: result.response };
      },
      upstream_select: async (ctx) => {
        if (blockingGuardrailDecision(guardrailDecisionsOf(ctx))) {
          await cancelGatewayUsageReservations({
            store: input.opts.usageLimitStore,
            reservations: usageReservations(ctx),
            reason: 'gateway_guardrail_blocked',
            nowMs: input.now(),
          });
          setUsageReservations(ctx, []);
          return;
        }
        if (ctx.response) {
          await settleOrCancelGatewayUsageReservations({
            store: input.opts.usageLimitStore,
            reservations: usageReservations(ctx),
            actuals: { requests: 1 },
            status: ctx.response.status,
            nowMs: input.now(),
          });
          setUsageReservations(ctx, []);
          return;
        }
        const result = await reserveGatewayUsageForMetrics(
          input,
          ctx,
          (metric) => metric === 'tokens' || metric === 'cost_usd',
        );
        if (!result.ok) {
          await cancelGatewayUsageReservations({
            store: input.opts.usageLimitStore,
            reservations: usageReservations(ctx),
            reason: 'usage_policy_reserve_failed',
            nowMs: input.now(),
          });
          setUsageReservations(ctx, []);
          return { kind: 'respond', response: result.response };
        }
      },
    },
  };
}

async function reserveGatewayUsageForMetrics(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
  includeMetric: (metric: GatewayUsageMetric) => boolean,
): Promise<{ ok: true } | { ok: false; response: Response }> {
  const policies = (ctx.runtimeSnapshot?.usagePolicies ?? []).filter((policy) =>
    includeMetric(policy.metric),
  );
  if (policies.length === 0) return { ok: true };
  const requestContext = requireGatewayRequestContext(ctx);
  const usageReserve = await reserveGatewayUsageAdmission({
    store: input.opts.usageLimitStore,
    policies,
    requestContext,
    requestId: ctx.requestId,
    requestBodyText: ctx.requestBodyText,
    parsedRequest: gatewayParsedRequest(input, ctx),
    loadPricingModels: () => gatewayPricingModels(input, ctx),
    nowMs: input.now(),
  });
  if (!usageReserve.ok) {
    publishGatewayUsageEvent(
      input.runBackgroundTask,
      input.opts.usageEventPublisher,
      usageReserve.event,
    );
    return { ok: false, response: usageViolationResponse(usageReserve.violation) };
  }
  setUsageReservations(ctx, [...usageReservations(ctx), ...usageReserve.reservations]);
  ctx.runtimeHints = { ...ctx.runtimeHints, budgetHeadroom: usageReserve.budgetHeadroom };
  publishGatewayUsageEvents(
    input.runBackgroundTask,
    input.opts.usageEventPublisher,
    usageReserve.events,
  );
  return { ok: true };
}

function usageViolationResponse(violation: GatewayUsageViolation): Response {
  const resetSeconds =
    violation.windowEnd === null
      ? 0
      : Math.max(0, Math.ceil((violation.windowEnd - Date.now()) / 1000));
  const remaining = Math.max(0, violation.limitValue - violation.currentValue);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'Retry-After': String(resetSeconds),
    'RateLimit-Limit': String(violation.limitValue),
    'RateLimit-Remaining': String(Math.floor(remaining)),
    'RateLimit-Reset': String(resetSeconds),
  };
  const code = violation.mode === 'budget' ? 'gateway_budget_exceeded' : 'rate_limit_exceeded';
  const message =
    violation.mode === 'budget' ? 'Gateway budget exceeded' : 'Gateway rate limit exceeded';
  return new Response(
    JSON.stringify({
      error: {
        code,
        message,
        reason: violation.reason,
        policyId: violation.policyId,
        resetAt: violation.windowEnd === null ? null : new Date(violation.windowEnd).toISOString(),
      },
    }),
    { status: 429, headers },
  );
}

export type { GatewayUsageReservation };
