import type { OTelSpan } from '@provon/telemetry-schema';
import type { GatewayFallbackStatusRange } from '../attempt/fallback-policy.js';
import type { GatewayRequestSummary, GatewayResponseSummary } from './types.js';

export type GatewayTraceCaptureMode = 'off' | 'all' | 'filtered';

/**
 * Runtime capture signals. `decision_action` is a domain-neutral match over
 * action tokens that capability plugins record on the request summary (for
 * example a guardrail decision vocabulary such as `block`/`audit`). Gateway
 * only compares opaque strings; the owning capability defines the tokens and
 * the API composition layer projects its evidence policy into this filter.
 */
export type GatewayTraceCaptureFilter =
  | { type: 'failed_response' }
  | { type: 'decision_action'; actions: readonly string[] }
  | { type: 'decision_rule'; ruleIds: readonly string[] }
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

/**
 * The generic trace capability ships no opinionated outcome rules.
 * Capability-owned evidence rules are projected in by the API runtime resolver
 * from each capability's evidence policy; diagnostic rules come from the
 * observability settings. An empty baseline means `filtered` with no
 * configured signal retains nothing rather than silently re-adding domain
 * rules.
 */
export const DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS: readonly GatewayTraceCaptureFilter[] = [];

/**
 * Neutral engine fallback used only when no projected config reaches the
 * capture evaluator. Production traffic always receives the resolver projection
 * (master mode + diagnostic filters + capability evidence). Hooks, the SDK and
 * the DSH plugin upload their own traces and are not governed by this setting.
 */
export function defaultGatewayTraceCaptureConfig(): GatewayTraceCaptureConfig {
  return {
    mode: 'filtered',
    filters: [],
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
  if (filter.type === 'decision_action') {
    return (input.request.decisionActions ?? []).some((action) => filter.actions.includes(action));
  }
  if (filter.type === 'decision_rule') {
    return (input.request.decisionRuleIds ?? []).some((ruleId) => filter.ruleIds.includes(ruleId));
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
