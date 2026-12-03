import { describe, expect, it } from 'vitest';
import { GatewayCircuitBreaker, InMemoryCircuitBreakerStore } from './circuit-breaker.js';
import type { GatewayCircuitBreakerPolicy } from './circuit-breaker.js';

const policy: GatewayCircuitBreakerPolicy = {
  enabled: true,
  failureThreshold: 3,
  openStateDurationMs: 1_000,
};

function clock(start = 0): { now: () => number; advance: (ms: number) => void } {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

describe('GatewayCircuitBreaker', () => {
  it('allows attempts when the policy is disabled', async () => {
    const breaker = new GatewayCircuitBreaker(new InMemoryCircuitBreakerStore(), () => 0);
    expect(await breaker.shouldAttempt('k', { enabled: false })).toBe(true);
    await breaker.recordFailure('k', { enabled: false });
    expect(await breaker.shouldAttempt('k', { enabled: false })).toBe(true);
  });

  it('opens after consecutive counted failures and blocks attempts', async () => {
    const time = clock();
    const breaker = new GatewayCircuitBreaker(new InMemoryCircuitBreakerStore(), time.now);

    await breaker.recordFailure('k', policy);
    await breaker.recordFailure('k', policy);
    expect(await breaker.shouldAttempt('k', policy)).toBe(true);
    await breaker.recordFailure('k', policy);
    expect(await breaker.shouldAttempt('k', policy)).toBe(false);
  });

  it('resets the failure count on success', async () => {
    const breaker = new GatewayCircuitBreaker(new InMemoryCircuitBreakerStore(), () => 0);
    await breaker.recordFailure('k', policy);
    await breaker.recordFailure('k', policy);
    await breaker.recordSuccess('k', policy);
    await breaker.recordFailure('k', policy);
    await breaker.recordFailure('k', policy);
    expect(await breaker.shouldAttempt('k', policy)).toBe(true);
  });

  it('half-opens after the open duration and closes on a successful probe', async () => {
    const time = clock();
    const breaker = new GatewayCircuitBreaker(new InMemoryCircuitBreakerStore(), time.now);
    await breaker.recordFailure('k', policy);
    await breaker.recordFailure('k', policy);
    await breaker.recordFailure('k', policy);
    expect(await breaker.shouldAttempt('k', policy)).toBe(false);

    time.advance(1_000);
    expect(await breaker.shouldAttempt('k', policy)).toBe(true);
    await breaker.recordSuccess('k', policy);
    expect(await breaker.shouldAttempt('k', policy)).toBe(true);
  });

  it('re-opens immediately when the half-open probe fails', async () => {
    const time = clock();
    const breaker = new GatewayCircuitBreaker(new InMemoryCircuitBreakerStore(), time.now);
    await breaker.recordFailure('k', policy);
    await breaker.recordFailure('k', policy);
    await breaker.recordFailure('k', policy);

    time.advance(1_000);
    expect(await breaker.shouldAttempt('k', policy)).toBe(true);
    await breaker.recordFailure('k', policy);
    expect(await breaker.shouldAttempt('k', policy)).toBe(false);
  });

  it('counts failures based on status codes and network errors', () => {
    const breaker = new GatewayCircuitBreaker(new InMemoryCircuitBreakerStore(), () => 0);
    expect(breaker.countsAsFailure(policy, { status: 429 })).toBe(true);
    expect(breaker.countsAsFailure(policy, { status: 503 })).toBe(true);
    expect(breaker.countsAsFailure(policy, { status: 200 })).toBe(false);
    expect(breaker.countsAsFailure(policy, { networkError: true })).toBe(true);
    expect(breaker.countsAsFailure({ enabled: false }, { status: 503 })).toBe(false);
  });
});
