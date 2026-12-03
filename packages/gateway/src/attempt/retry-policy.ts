import { parseRetryAfterMs } from '../http/retry-after.js';
import type { GatewayFallbackStatusRange } from './fallback-policy.js';

export interface GatewayRetryPolicy {
  enabled: boolean;
  maxRetries?: number;
  statusCodes?: number[];
  statusRanges?: GatewayFallbackStatusRange[];
  networkErrors?: boolean;
  followRetryAfter?: boolean;
  maxRetryAfterMs?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export interface NormalizedGatewayRetryPolicy {
  enabled: boolean;
  maxRetries: number;
  statusCodes: number[];
  statusRanges: Array<{ from: number; to: number }>;
  networkErrors: boolean;
  followRetryAfter: boolean;
  maxRetryAfterMs: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface RetryDecision {
  retry: boolean;
  delayMs: number;
  reason: 'status' | 'network_error' | null;
}

export function retryDecisionForStatus(input: {
  policy: GatewayRetryPolicy | undefined;
  status: number;
  headers: Headers;
  attemptNumber: number;
  /**
   * The attempt's clock. An HTTP-date `Retry-After` is only meaningful relative
   * to it; falling back to wall-clock time here would make the same response
   * produce a different delay under the executor's injected clock.
   */
  nowMs?: number;
}): RetryDecision {
  const policy = normalizedRetryPolicy(input.policy);
  if (!policy.enabled || input.attemptNumber >= policy.maxRetries) {
    return noRetry();
  }
  if (!matchesStatus(policy, input.status)) return noRetry();
  return {
    retry: true,
    delayMs: retryDelayMs(policy, input.headers, input.attemptNumber, input.nowMs),
    reason: 'status',
  };
}

export function retryDecisionForNetworkError(input: {
  policy: GatewayRetryPolicy | undefined;
  attemptNumber: number;
}): RetryDecision {
  const policy = normalizedRetryPolicy(input.policy);
  if (!policy.enabled || !policy.networkErrors || input.attemptNumber >= policy.maxRetries) {
    return noRetry();
  }
  return {
    retry: true,
    delayMs: backoffDelayMs(policy, input.attemptNumber),
    reason: 'network_error',
  };
}

export function normalizedRetryPolicy(
  policy: GatewayRetryPolicy | undefined,
): NormalizedGatewayRetryPolicy {
  return {
    enabled: policy?.enabled ?? true,
    maxRetries: policy?.maxRetries ?? 0,
    statusCodes: policy?.statusCodes ?? [429],
    statusRanges: policy?.statusRanges ?? [{ from: 500, to: 599 }],
    networkErrors: policy?.networkErrors ?? false,
    followRetryAfter: policy?.followRetryAfter ?? true,
    maxRetryAfterMs: policy?.maxRetryAfterMs ?? 60_000,
    baseDelayMs: policy?.baseDelayMs ?? 250,
    maxDelayMs: policy?.maxDelayMs ?? 2_000,
  };
}

function retryDelayMs(
  policy: NormalizedGatewayRetryPolicy,
  headers: Headers,
  attemptNumber: number,
  nowMs: number | undefined,
): number {
  if (!policy.followRetryAfter) return backoffDelayMs(policy, attemptNumber);
  const retryAfter = parseRetryAfterMs(headers, nowMs);
  if (retryAfter === null || retryAfter > policy.maxRetryAfterMs) {
    return backoffDelayMs(policy, attemptNumber);
  }
  return retryAfter;
}

function backoffDelayMs(policy: NormalizedGatewayRetryPolicy, attemptNumber: number): number {
  return Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** attemptNumber);
}

function matchesStatus(policy: NormalizedGatewayRetryPolicy, status: number): boolean {
  if (policy.statusCodes.includes(status)) return true;
  return policy.statusRanges.some((range) => status >= range.from && status <= range.to);
}

function noRetry(): RetryDecision {
  return { retry: false, delayMs: 0, reason: null };
}
