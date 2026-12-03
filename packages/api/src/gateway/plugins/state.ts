import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayAttemptResult } from '@provon/gateway/attempt/types';
import type { GatewayUsageReservation } from '@provon/gateway/usage/limits';
import type { RequestContext } from '@provon/auth/request-context';

export type GatewayResolvedRequestContext = RequestContext;

export const GATEWAY_PLUGIN_STATE = {
  usageReservations: 'gateway.usage_reservations',
  observability: 'gateway.observability',
  responseTelemetry: 'gateway.response_telemetry',
  modelPricing: 'gateway.model_pricing',
} as const;

export function requireGatewayRequestContext(
  ctx: GatewayPipelineContext,
): GatewayResolvedRequestContext {
  if (!ctx.requestContext) throw new Error('gateway request context is not available');
  return ctx.requestContext as GatewayResolvedRequestContext;
}

export function requireGatewayExecution(ctx: GatewayPipelineContext): GatewayAttemptResult {
  if (!ctx.execution) throw new Error('gateway execution result is not available');
  return ctx.execution;
}

export function usageReservations(ctx: GatewayPipelineContext): GatewayUsageReservation[] {
  return stateValue<GatewayUsageReservation[]>(ctx, GATEWAY_PLUGIN_STATE.usageReservations) ?? [];
}

export function setUsageReservations(
  ctx: GatewayPipelineContext,
  reservations: GatewayUsageReservation[],
): void {
  ctx.state.set(GATEWAY_PLUGIN_STATE.usageReservations, reservations);
}

export function stateValue<T>(ctx: GatewayPipelineContext, key: string): T | undefined {
  return ctx.state.get(key) as T | undefined;
}
