import { describe, expect, it } from 'vitest';
import { GatewayLoadBalancer } from './load-balance.js';
import { planGatewayUpstreams } from './planner.js';
import type { GatewayRoutingPolicy } from './planner.js';
import type { GatewayUpstream } from './types.js';

describe('planGatewayUpstreams', () => {
  it('prefers the least busy target', () => {
    expect(
      planGatewayUpstreams({
        scope: 'planner-test',
        loadBalancer: new GatewayLoadBalancer(),
        upstreams: [upstream('busy', { inFlight: 8 }), upstream('idle', { inFlight: 1 })],
        policy: scorer('least-busy'),
        requestBodyText: requestBody(),
      }).map((entry) => entry.target?.id),
    ).toEqual(['idle', 'busy']);
  });

  it('prefers the lowest latency target', () => {
    expect(
      planGatewayUpstreams({
        scope: 'planner-test',
        loadBalancer: new GatewayLoadBalancer(),
        upstreams: [
          upstream('slow', { latencyEwmaMs: 800 }),
          upstream('fast', { latencyEwmaMs: 120 }),
        ],
        policy: scorer('lowest-latency'),
        requestBodyText: requestBody(),
      }).map((entry) => entry.target?.id),
    ).toEqual(['fast', 'slow']);
  });

  it('prefers higher budget headroom for budget-aware routing', () => {
    expect(
      planGatewayUpstreams({
        scope: 'planner-test',
        loadBalancer: new GatewayLoadBalancer(),
        upstreams: [
          upstream('low-budget', { budgetHeadroom: 1 }),
          upstream('high-budget', { budgetHeadroom: 100 }),
        ],
        policy: scorer('budget-aware'),
        requestBodyText: requestBody(),
      }).map((entry) => entry.target?.id),
    ).toEqual(['high-budget', 'low-budget']);
  });

  it('filters unavailable targets for health-aware routing', () => {
    expect(
      planGatewayUpstreams({
        scope: 'planner-test',
        loadBalancer: new GatewayLoadBalancer(),
        upstreams: [
          upstream('available', { availability: 'available', healthStatus: 'healthy' }),
          upstream('cooldown', { availability: 'quarantined', healthStatus: 'unhealthy' }),
        ],
        policy: {
          filters: { health: { excludeUnavailable: true } },
          scorer: { strategy: 'health-aware' },
        },
        requestBodyText: requestBody(),
      }).map((entry) => entry.target?.id),
    ).toEqual(['available']);
  });

  it('advances the round-robin tie-break across calls sharing one caller-owned balancer', () => {
    const upstreams = [upstream('first'), upstream('second')];
    const policy = scorer('balanced');
    // Counters live in the injected balancer; a fresh instance per call would pin
    // the order and turn round-robin into a fixed sequence.
    const loadBalancer = new GatewayLoadBalancer();

    expect(
      planGatewayUpstreams({
        scope: 'planner-test',
        loadBalancer,
        upstreams,
        policy,
        requestBodyText: requestBody(),
      }).map((entry) => entry.target?.id),
    ).toEqual(['first', 'second']);
    expect(
      planGatewayUpstreams({
        scope: 'planner-test',
        loadBalancer,
        upstreams,
        policy,
        requestBodyText: requestBody(),
      }).map((entry) => entry.target?.id),
    ).toEqual(['second', 'first']);
  });
});

function scorer(
  strategy: NonNullable<GatewayRoutingPolicy['scorer']>['strategy'],
): GatewayRoutingPolicy {
  return { scorer: { strategy }, tieBreaker: 'round-robin' };
}

function upstream(
  id: string,
  signals: NonNullable<GatewayUpstream['routingSignals']> = {},
  target: Partial<NonNullable<GatewayUpstream['target']>> = {},
): GatewayUpstream {
  return {
    provider: 'openai',
    apiKey: `sk-${id}`,
    authType: 'byok',
    targetId: id,
    target: {
      id,
      displayName: id,
      provider: 'openai',
      enabled: true,
      priority: 0,
      updatedAt: 1,
      ...target,
    },
    credential: {
      id: `cred-${id}`,
      fingerprint: `fp-${id}`,
      enabled: true,
      priority: 0,
      updatedAt: 1,
    },
    routingSignals: signals,
  };
}

function requestBody(): string {
  return JSON.stringify({
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: 'hello' }],
  });
}
