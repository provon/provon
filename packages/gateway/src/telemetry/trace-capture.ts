import type { OTelSpan } from '@provon/telemetry-schema';
import type { GatewayFallbackStatusRange } from '../attempt/fallback-policy.js';
import { blockingGuardrailDecision } from '@provon/guardrails/decision';
import type { GatewayRequestSummary, GatewayResponseSummary } from './types.js';

export type GatewayTraceCaptureMode = 'off' | 'all' | 'filtered';

export type GatewayTraceCaptureFilter =
  | { type: 'failed_response' }
  | { type: 'blocked_request' }
  | { type: 'recovered_request' }
  | { type: 'duration_ms'; op: 'gte'; value: number }
  | { type: 'cost_usd'; op: 'gte'; value: number }
  | { type: 'tokens'; op: 'gte'; value: number }
  | {
      type: 'status_code';
      codes?: number[];
      ranges?: GatewayFallbackStatusRange[];
    }
  | {
      type: 'provider_error_category';
      categories: string[];
    };

export interface GatewayTraceCaptureConfig {
  mode: GatewayTraceCaptureMode;
  filters?: GatewayTraceCaptureFilter[];
  /**
   * Whether model-review calls made while serving a retained request are
   * included as child spans of that request's trace. Defaults to true: a trace
   * kept for a block or failure should show the decision it relied on.
   */
  includeModelReviews?: boolean;
}

export const DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS: readonly GatewayTraceCaptureFilter[] = [
  { type: 'blocked_request' },
  { type: 'failed_response' },
];

/**
 * New projects retain the requests that carry evidence — guardrail blocks and
 * failed exchanges — instead of every successful call. This keeps the first
 * trace a new user sees meaningful without storing all model traffic. Hooks,
 * the SDK and the DSH plugin upload their own traces and are not governed by
 * this Gateway setting.
 */
export function defaultGatewayTraceCaptureConfig(): GatewayTraceCaptureConfig {
  return {
    mode: 'filtered',
    filters: [{ type: 'blocked_request' }, { type: 'failed_response' }],
    includeModelReviews: true,
  };
}

/** Model-review spans accompany the retained trace unless explicitly disabled. */
export function gatewayTraceCaptureIncludesModelReviews(
  config: GatewayTraceCaptureConfig | null | undefined,
): boolean {
  return config?.includeModelReviews !== false;
}

export interface GatewayTraceCaptureEvaluationInput {
  traceCapture?: GatewayTraceCaptureConfig | null;
  request: GatewayRequestSummary;
  response: GatewayResponseSummary;
  attemptSpans?: readonly OTelSpan[];
  actualCostUsd?: number;
  actualTokens?: number;
}

export type GatewayTraceCapturePreBodyDecision = 'capture' | 'skip' | 'needs_response_body';

export function decideGatewayTraceCaptureBeforeResponseBody(
  input: GatewayTraceCaptureEvaluationInput,
): GatewayTraceCapturePreBodyDecision {
  const config = input.traceCapture ?? defaultGatewayTraceCaptureConfig();
  if (config.mode === 'off') return 'skip';
  if (config.mode === 'all') return 'capture';

  const filters = gatewayTraceCaptureFilters(config);
  if (filters.some((filter) => gatewayTraceCaptureKnownSignalMatches(filter, input))) {
    return 'capture';
  }
  if (filters.some((filter) => gatewayTraceCaptureFilterMayNeedResponseBody(filter, input))) {
    return 'needs_response_body';
  }
  return 'skip';
}

export function shouldCaptureGatewayTrace(input: GatewayTraceCaptureEvaluationInput): boolean {
  const config = input.traceCapture ?? defaultGatewayTraceCaptureConfig();
  if (config.mode === 'off') return false;
  if (config.mode === 'all') return true;
  const filters = gatewayTraceCaptureFilters(config);
  return filters.some((filter) => gatewayTraceCaptureFilterMatches(filter, input));
}

function gatewayTraceCaptureFilters(
  config: GatewayTraceCaptureConfig,
): readonly GatewayTraceCaptureFilter[] {
  return config.filters?.length ? config.filters : DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS;
}

function gatewayTraceCaptureFilterMatches(
  filter: GatewayTraceCaptureFilter,
  input: GatewayTraceCaptureEvaluationInput,
): boolean {
  if (filter.type === 'failed_response') {
    return input.response.status >= 400 || Boolean(input.response.errorType);
  }
  if (filter.type === 'blocked_request') {
    return isBlockedGatewayRequest(input.request, input.response);
  }
  if (filter.type === 'recovered_request') {
    return input.response.status < 400 && (input.attemptSpans ?? []).some(isErrorAttemptSpan);
  }
  if (filter.type === 'duration_ms') {
    return input.response.durationMs >= filter.value;
  }
  if (filter.type === 'cost_usd') {
    return (input.actualCostUsd ?? 0) >= filter.value;
  }
  if (filter.type === 'tokens') {
    return (input.actualTokens ?? 0) >= filter.value;
  }
  if (filter.type === 'status_code') {
    return statusMatches(input.response.status, filter);
  }
  if (filter.type === 'provider_error_category') {
    return providerErrorCategories(input).some((category) => filter.categories.includes(category));
  }
  return false;
}

function gatewayTraceCaptureKnownSignalMatches(
  filter: GatewayTraceCaptureFilter,
  input: GatewayTraceCaptureEvaluationInput,
): boolean {
  if (filter.type === 'duration_ms') {
    return input.response.durationMs >= filter.value;
  }
  if (filter.type === 'cost_usd') {
    return (input.actualCostUsd ?? 0) >= filter.value;
  }
  if (filter.type === 'tokens') {
    return (input.actualTokens ?? 0) >= filter.value;
  }
  return gatewayTraceCaptureFilterMatches(filter, input);
}

function gatewayTraceCaptureFilterMayNeedResponseBody(
  filter: GatewayTraceCaptureFilter,
  input: GatewayTraceCaptureEvaluationInput,
): boolean {
  if (filter.type === 'duration_ms') return true;
  if (filter.type === 'cost_usd') return true;
  if (filter.type === 'tokens') return true;
  if (filter.type === 'provider_error_category') {
    return input.response.status >= 400;
  }
  return false;
}

function isBlockedGatewayRequest(
  request: GatewayRequestSummary,
  response: GatewayResponseSummary,
): boolean {
  const blocking = blockingGuardrailDecision(request.guardrailDecisions);
  if (blocking) return true;
  const category = response.errorClassification?.category;
  return category === 'gateway_policy_blocked' || category === 'usage_limit_exceeded';
}

function isErrorAttemptSpan(span: OTelSpan): boolean {
  if (String(span.status ?? '').toUpperCase() === 'ERROR') return true;
  const status = numberAttribute(span.attributes['http.response.status_code']);
  if (status !== null && status >= 400) return true;
  return typeof span.attributes['error.type'] === 'string';
}

function statusMatches(
  status: number,
  filter: Extract<GatewayTraceCaptureFilter, { type: 'status_code' }>,
): boolean {
  if (filter.codes?.includes(status)) return true;
  return (filter.ranges ?? []).some((range) => status >= range.from && status <= range.to);
}

function providerErrorCategories(input: GatewayTraceCaptureEvaluationInput): string[] {
  const categories = new Set<string>();
  const responseCategory = input.response.errorClassification?.category;
  if (responseCategory) categories.add(responseCategory);
  for (const span of input.attemptSpans ?? []) {
    const category = span.attributes['gateway.error.category'];
    if (typeof category === 'string' && category) categories.add(category);
  }
  return [...categories];
}

function numberAttribute(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
