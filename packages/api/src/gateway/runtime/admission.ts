import { actorApiKeyId } from '@provon/auth/request-context';
import { hashGatewayUsageEventId } from '@provon/gateway/usage/usage-ids';
import { estimateMaxRequestCost } from '@provon/gateway/usage/estimate-max-request-cost';
import { type ModelPrice } from '@provon/model-pricing/types';
import type { RequestContext } from '@provon/auth/request-context';
import {
  estimateGatewayRequestTokens,
  filterActiveGatewayUsagePolicies,
  type GatewayUsageLimitStore,
  type GatewayUsageDecision,
  type GatewayUsageEvent,
  type GatewayUsageEventPublisher,
  type GatewayUsageMetric,
  type GatewayUsagePolicy,
  type GatewayUsageReservation,
  type GatewayUsageViolation,
  usagePolicyScope,
} from '@provon/gateway/usage/limits';
import { GatewayParsedRequest } from '@provon/gateway/request/parse';

export interface ReserveGatewayUsageAdmissionInput {
  store?: GatewayUsageLimitStore;
  policies: readonly GatewayUsagePolicy[];
  requestContext: RequestContext;
  requestId: string;
  requestBodyText: string;
  parsedRequest: GatewayParsedRequest;
  pricingModels?: readonly ModelPrice[];
  loadPricingModels?: () => Promise<readonly ModelPrice[] | undefined>;
  nowMs: number;
}

export type ReserveGatewayUsageAdmissionResult =
  | {
      ok: true;
      reservations: GatewayUsageReservation[];
      decisions: GatewayUsageDecision[];
      events: GatewayUsageEvent[];
      usedUsageLimits: boolean;
      budgetHeadroom: number | null;
    }
  | { ok: false; violation: GatewayUsageViolation; event: GatewayUsageEvent };

export async function reserveGatewayUsageAdmission(
  input: ReserveGatewayUsageAdmissionInput,
): Promise<ReserveGatewayUsageAdmissionResult> {
  if (!input.store) {
    return admissionAllowedWithoutUsageLimits();
  }
  const apiKeyId = actorApiKeyId(input.requestContext.actor);
  const requestModel = input.parsedRequest.metadata.requestModel ?? null;
  const policies = filterActiveGatewayUsagePolicies(input.policies, {
    organizationId: input.requestContext.organizationId,
    projectId: input.requestContext.projectId,
    apiKeyId,
    model: requestModel,
  });
  if (policies.length === 0) {
    return admissionAllowedWithoutUsageLimits();
  }

  const pricingModels =
    input.pricingModels ??
    (policies.some((policy) => policy.metric === 'cost_usd')
      ? await input.loadPricingModels?.()
      : undefined);
  const costEstimate = estimateMaxRequestCost(
    {
      requestBodyText: input.requestBodyText,
      requestMetadata: input.parsedRequest.metadata,
      requestModel,
    },
    { models: pricingModels },
  );
  const estimates: Partial<Record<GatewayUsageMetric, number>> = {
    requests: 1,
    tokens: estimateGatewayRequestTokens({
      requestBodyText: input.requestBodyText,
      body: input.parsedRequest.body,
      outputFloor: outputFloorForTokenPolicies(policies),
    }),
    cost_usd: costEstimate.estimatedCostUsd,
  };
  const result = await input.store.reserve({
    requestId: input.requestId,
    policies,
    estimates,
    provider: costEstimate.details.provider ?? null,
    model: costEstimate.details.model ?? requestModel,
    nowMs: input.nowMs,
  });
  if (!result.ok) {
    return {
      ok: false,
      violation: result.violation,
      event: gatewayUsageViolationEvent({
        requestContext: input.requestContext,
        requestId: input.requestId,
        policies,
        violation: result.violation,
        apiKeyId,
        model: costEstimate.details.model ?? requestModel,
        occurredAt: input.nowMs,
      }),
    };
  }
  return {
    ok: true,
    reservations: result.reservations,
    decisions: result.decisions,
    events: result.decisions.map((decision) =>
      gatewayUsageThresholdEvent({
        requestContext: input.requestContext,
        requestId: input.requestId,
        policies,
        decision,
        apiKeyId,
        model: costEstimate.details.model ?? requestModel,
        occurredAt: input.nowMs,
      }),
    ),
    usedUsageLimits: true,
    budgetHeadroom: budgetHeadroomFromDecisions(result.decisions),
  };
}

export function publishGatewayUsageEvents(
  runBackgroundTask: (task: Promise<void>) => void,
  publisher: GatewayUsageEventPublisher | undefined,
  events: GatewayUsageEvent[],
): void {
  for (const event of events) publishGatewayUsageEvent(runBackgroundTask, publisher, event);
}

export function publishGatewayUsageEvent(
  runBackgroundTask: (task: Promise<void>) => void,
  publisher: GatewayUsageEventPublisher | undefined,
  event: GatewayUsageEvent,
): void {
  if (!publisher) return;
  runBackgroundTask(
    publisher.publish(event).catch((err: unknown) => {
      console.error('[gateway-usage-event] publish failed', err);
    }),
  );
}

export async function settleOrCancelGatewayUsageReservations(input: {
  store?: GatewayUsageLimitStore;
  reservations: GatewayUsageReservation[];
  actuals: Partial<Record<GatewayUsageMetric, number>>;
  status: number;
  nowMs: number;
}): Promise<void> {
  if (!input.store || input.reservations.length === 0) return;
  // The final client status is not a reliable signal of upstream consumption:
  // an output guardrail may reject the exchange after the provider already
  // served tokens. When actual usage exists, settle against it even for a 4xx
  // final status; only calls that never consumed upstream resources (preflight
  // input rejections, provider errors with no usage) release the reservation.
  const consumedUpstream =
    (typeof input.actuals.tokens === 'number' && input.actuals.tokens > 0) ||
    (typeof input.actuals.cost_usd === 'number' && input.actuals.cost_usd > 0);
  if (input.status >= 400 && !consumedUpstream) {
    await cancelGatewayUsageReservations({
      store: input.store,
      reservations: input.reservations,
      reason: `gateway_response_${input.status}`,
      nowMs: input.nowMs,
    });
    return;
  }
  await input.store
    .settle({
      reservations: input.reservations,
      actuals: input.actuals,
      status: input.status,
      nowMs: input.nowMs,
    })
    .catch((err) => {
      console.error('Failed to settle gateway usage reservations:', err);
    });
}

export async function cancelGatewayUsageReservations(input: {
  store?: GatewayUsageLimitStore;
  reservations: GatewayUsageReservation[];
  reason: string;
  nowMs: number;
}): Promise<void> {
  if (!input.store || input.reservations.length === 0) return;
  await input.store
    .cancel({
      reservations: input.reservations,
      reason: input.reason,
      nowMs: input.nowMs,
    })
    .catch((err) => {
      console.error('Failed to cancel gateway usage reservations:', err);
    });
}

function admissionAllowedWithoutUsageLimits(): ReserveGatewayUsageAdmissionResult {
  return {
    ok: true,
    reservations: [],
    decisions: [],
    events: [],
    usedUsageLimits: false,
    budgetHeadroom: null,
  };
}

function budgetHeadroomFromDecisions(decisions: GatewayUsageDecision[]): number | null {
  const values = decisions
    .map((decision) => decision.remainingValue)
    .filter((value) => Number.isFinite(value));
  return values.length > 0 ? Math.min(...values) : null;
}

function gatewayUsageViolationEvent(input: {
  requestContext: RequestContext;
  requestId: string;
  policies: GatewayUsagePolicy[];
  violation: GatewayUsageViolation;
  apiKeyId: string | null;
  model: string | null;
  occurredAt: number;
}): GatewayUsageEvent {
  const policy = policyForEvent(input.policies, input.violation.policyId);
  const remainingValue = Math.max(0, input.violation.limitValue - input.violation.currentValue);
  return {
    id: hashGatewayUsageEventId('violation', input.requestId, input.violation.policyId),
    type: 'gateway.usage.violation',
    organizationId: input.requestContext.organizationId,
    projectId: input.requestContext.projectId,
    apiKeyId: input.apiKeyId,
    requestId: input.requestId,
    policyId: input.violation.policyId,
    ...usagePolicyScope(policy),
    model: policy.model ?? input.model,
    metric: input.violation.metric,
    mode: input.violation.mode,
    reason: input.violation.reason,
    limitValue: input.violation.limitValue,
    usedValue: input.violation.currentValue,
    reservedValue: 0,
    remainingValue,
    requestedValue: input.violation.requestedValue,
    windowStart: input.violation.windowStart,
    windowEnd: input.violation.windowEnd,
    occurredAt: input.occurredAt,
  };
}

function gatewayUsageThresholdEvent(input: {
  requestContext: RequestContext;
  requestId: string;
  policies: GatewayUsagePolicy[];
  decision: GatewayUsageDecision;
  apiKeyId: string | null;
  model: string | null;
  occurredAt: number;
}): GatewayUsageEvent {
  const policy = policyForEvent(input.policies, input.decision.policyId);
  return {
    id: hashGatewayUsageEventId(
      'threshold',
      input.requestId,
      input.decision.policyId,
      input.decision.metric,
    ),
    type: 'gateway.usage.threshold_crossed',
    organizationId: input.requestContext.organizationId,
    projectId: input.requestContext.projectId,
    apiKeyId: input.apiKeyId,
    requestId: input.requestId,
    policyId: input.decision.policyId,
    ...usagePolicyScope(policy),
    model: policy.model ?? input.model,
    metric: input.decision.metric,
    mode: input.decision.mode,
    limitValue: input.decision.limitValue,
    usedValue: input.decision.usedValue,
    reservedValue: input.decision.reservedValueAfter,
    remainingValue: input.decision.remainingValue,
    requestedValue: input.decision.reservedValue,
    windowStart: input.decision.windowStart,
    windowEnd: input.decision.windowEnd,
    occurredAt: input.occurredAt,
  };
}

function policyForEvent(policies: GatewayUsagePolicy[], policyId: string): GatewayUsagePolicy {
  const policy = policies.find((entry) => entry.id === policyId);
  if (!policy) {
    throw new Error(`Gateway usage policy ${policyId} was not returned by active policy lookup`);
  }
  return policy;
}

function outputFloorForTokenPolicies(
  policies: { metric: GatewayUsageMetric; limitValue: number }[],
): number {
  const smallestTokenLimit = Math.min(
    ...policies
      .filter((policy) => policy.metric === 'tokens')
      .map((policy) => policy.limitValue)
      .filter((value) => Number.isFinite(value) && value > 0),
  );
  if (!Number.isFinite(smallestTokenLimit)) return 1024;
  return Math.max(1, Math.min(1024, Math.floor(smallestTokenLimit / 4)));
}
