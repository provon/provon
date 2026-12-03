import type { GatewayBodyMetadata } from '../request/metadata.js';
import { GatewayLoadBalancer, type GatewayLoadBalanceStrategy } from './load-balance.js';
import type { GatewayTargetAvailability, GatewayTargetHealthStatus } from './target-state.js';
import type { GatewayUpstream } from './types.js';
import { estimateMaxRequestCost } from '../usage/estimate-max-request-cost.js';

export type GatewayRoutingScoreKey =
  | 'priority'
  | 'cost'
  | 'latency'
  | 'load'
  | 'budgetHeadroom'
  | 'health';

export type GatewayRoutingScorerStrategy =
  | 'balanced'
  | 'least-busy'
  | 'lowest-latency'
  | 'cost-aware'
  | 'budget-aware'
  | 'health-aware';

export interface GatewayRoutingHealthFilter {
  excludeUnavailable?: boolean;
}

export interface GatewayRoutingPolicy {
  filters?: {
    health?: GatewayRoutingHealthFilter;
  };
  scorer?: {
    strategy?: GatewayRoutingScorerStrategy;
    weights?: Partial<Record<GatewayRoutingScoreKey, number>>;
  };
  tieBreaker?: GatewayLoadBalanceStrategy;
}

export interface PlanGatewayUpstreamsInput {
  upstreams: readonly GatewayUpstream[];
  policy?: GatewayRoutingPolicy | null;
  requestBodyText: string;
  requestMetadata?: GatewayBodyMetadata;
  requestModel?: string | null;
  costEstimateCache?: Map<string, number | null>;
  /**
   * Balancer holding the tie-break counters. Required so counters live in a
   * caller-owned instance instead of process-global state shared by every
   * project.
   */
  loadBalancer: GatewayLoadBalancer;
  /** Caller-owned counter namespace, e.g. project + provider. */
  scope: string;
}

interface Candidate {
  upstream: GatewayUpstream;
  index: number;
  raw: Record<GatewayRoutingScoreKey, number | null>;
  score: number;
}

const PRESET_WEIGHTS: Record<
  GatewayRoutingScorerStrategy,
  Record<GatewayRoutingScoreKey, number>
> = {
  balanced: {
    priority: 0.25,
    cost: 0.15,
    latency: 0.25,
    load: 0.2,
    budgetHeadroom: 0.1,
    health: 0.05,
  },
  'least-busy': {
    priority: 0.05,
    cost: 0,
    latency: 0.1,
    load: 0.85,
    budgetHeadroom: 0,
    health: 0,
  },
  'lowest-latency': {
    priority: 0.05,
    cost: 0,
    latency: 0.85,
    load: 0.05,
    budgetHeadroom: 0,
    health: 0.05,
  },
  'cost-aware': {
    priority: 0.05,
    cost: 0.85,
    latency: 0.05,
    load: 0,
    budgetHeadroom: 0,
    health: 0.05,
  },
  'budget-aware': {
    priority: 0.05,
    cost: 0.15,
    latency: 0,
    load: 0,
    budgetHeadroom: 0.75,
    health: 0.05,
  },
  'health-aware': {
    priority: 0.05,
    cost: 0,
    latency: 0.2,
    load: 0.05,
    budgetHeadroom: 0,
    health: 0.7,
  },
};

export function planGatewayUpstreams(input: PlanGatewayUpstreamsInput): GatewayUpstream[] {
  const policy = input.policy ?? null;
  const filtered = input.upstreams.filter((upstream) => matchesFilters(upstream, policy));
  if (filtered.length <= 1) return [...filtered];

  const weights = routingWeights(policy);
  const hasScoring = Object.values(weights).some((value) => value > 0);
  if (!hasScoring) return tieBreak(filtered, policy, input);
  const scoringInput = input.costEstimateCache
    ? input
    : { ...input, costEstimateCache: new Map<string, number | null>() };

  const candidates = filtered.map<Candidate>((upstream, index) => ({
    upstream,
    index,
    raw: rawSignals(upstream, scoringInput),
    score: 0,
  }));
  const normalized = normalizedSignalScores(candidates);
  for (const candidate of candidates) {
    candidate.score = (Object.keys(weights) as GatewayRoutingScoreKey[]).reduce(
      (sum, key) => sum + (weights[key] ?? 0) * (normalized.get(candidate)?.[key] ?? 0.5),
      0,
    );
  }

  const tieRank = tieRanks(
    candidates.map((candidate) => candidate.upstream),
    policy,
    input,
  );
  return [...candidates]
    .sort(
      (left, right) =>
        right.score - left.score ||
        (tieRank.get(left.upstream) ?? left.index) - (tieRank.get(right.upstream) ?? right.index) ||
        left.index - right.index,
    )
    .map((candidate) => candidate.upstream);
}

function matchesFilters(upstream: GatewayUpstream, policy: GatewayRoutingPolicy | null): boolean {
  const filters = policy?.filters;
  if (!filters) return true;
  if (filters.health?.excludeUnavailable ?? false) {
    const availability = upstream.routingSignals?.availability ?? 'available';
    if (availability !== 'available') return false;
  }
  return true;
}

function routingWeights(
  policy: GatewayRoutingPolicy | null,
): Record<GatewayRoutingScoreKey, number> {
  const preset = policy?.scorer?.strategy ?? 'balanced';
  const weights = { ...PRESET_WEIGHTS[preset] };
  for (const [key, value] of Object.entries(policy?.scorer?.weights ?? {})) {
    if (isRoutingScoreKey(key) && typeof value === 'number' && Number.isFinite(value)) {
      weights[key] = Math.max(0, value);
    }
  }
  return weights;
}

function rawSignals(
  upstream: GatewayUpstream,
  input: PlanGatewayUpstreamsInput,
): Record<GatewayRoutingScoreKey, number | null> {
  const targetPriority = upstream.target?.priority ?? 0;
  const credentialPriority = upstream.credential?.priority ?? 0;
  return {
    priority: targetPriority + credentialPriority / 1000,
    cost: estimateCost(upstream, input),
    latency: finiteSignal(upstream.routingSignals?.latencyEwmaMs),
    load: finiteSignal(upstream.routingSignals?.inFlight),
    budgetHeadroom: finiteSignal(upstream.routingSignals?.budgetHeadroom),
    health: healthScore(
      upstream.routingSignals?.availability ?? 'available',
      upstream.routingSignals?.healthStatus ?? 'unknown',
      upstream.routingSignals?.successEwma ?? null,
    ),
  };
}

function estimateCost(upstream: GatewayUpstream, input: PlanGatewayUpstreamsInput): number | null {
  const requestModel = upstream.modelBinding?.upstreamModelId ?? input.requestModel ?? null;
  const cacheKey = `${upstream.provider}\0${requestModel ?? ''}`;
  const cached = input.costEstimateCache?.get(cacheKey);
  if (cached !== undefined) return cached;
  const estimate = estimateMaxRequestCost({
    requestBodyText: input.requestBodyText,
    ...(input.requestMetadata ? { requestMetadata: input.requestMetadata } : {}),
    providerName: upstream.provider,
    requestModel,
  });
  const value = estimate.pricingSource === 'default' ? estimate.estimatedCostUsd : null;
  input.costEstimateCache?.set(cacheKey, value);
  return value;
}

function normalizedSignalScores(
  candidates: Candidate[],
): Map<Candidate, Record<GatewayRoutingScoreKey, number>> {
  const out = new Map<Candidate, Record<GatewayRoutingScoreKey, number>>();
  for (const candidate of candidates) {
    out.set(candidate, {
      priority: 0.5,
      cost: 0.5,
      latency: 0.5,
      load: 0.5,
      budgetHeadroom: 0.5,
      health: candidate.raw.health ?? 0.5,
    });
  }
  normalizeKey(candidates, out, 'priority', true);
  normalizeKey(candidates, out, 'cost', true);
  normalizeKey(candidates, out, 'latency', true);
  normalizeKey(candidates, out, 'load', true);
  normalizeKey(candidates, out, 'budgetHeadroom', false);
  return out;
}

function normalizeKey(
  candidates: Candidate[],
  scores: Map<Candidate, Record<GatewayRoutingScoreKey, number>>,
  key: GatewayRoutingScoreKey,
  invert: boolean,
): void {
  const values = candidates
    .map((candidate) => candidate.raw[key])
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (values.length === 0) return;
  const min = Math.min(...values);
  const max = Math.max(...values);
  for (const candidate of candidates) {
    const value = candidate.raw[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    const score = max === min ? 0.5 : (value - min) / (max - min);
    const target = scores.get(candidate);
    if (target) target[key] = invert ? 1 - score : score;
  }
}

function healthScore(
  availability: GatewayTargetAvailability,
  healthStatus: GatewayTargetHealthStatus,
  successEwma: number | null,
): number {
  if (availability !== 'available') return 0;
  if (typeof successEwma === 'number' && Number.isFinite(successEwma)) return successEwma;
  if (healthStatus === 'healthy') return 1;
  if (healthStatus === 'degraded') return 0.5;
  if (healthStatus === 'unhealthy') return 0;
  return 0.75;
}

/**
 * Tie-breaking rotates only if the round-robin counters outlive a single plan:
 * a balancer built per call starts every request at the first candidate, which
 * turns `round-robin` into a fixed order. Callers own the balancer and pass a
 * project-scoped key so counters never leak between projects.
 */
function tieBreak(
  upstreams: GatewayUpstream[],
  policy: GatewayRoutingPolicy | null,
  input: PlanGatewayUpstreamsInput,
): GatewayUpstream[] {
  return input.loadBalancer.order(input.scope, upstreams, {
    enabled: true,
    strategy: policy?.tieBreaker ?? 'round-robin',
  });
}

function tieRanks(
  upstreams: GatewayUpstream[],
  policy: GatewayRoutingPolicy | null,
  input: PlanGatewayUpstreamsInput,
): Map<GatewayUpstream, number> {
  const ordered = tieBreak(upstreams, policy, input);
  return new Map(ordered.map((upstream, index) => [upstream, index]));
}

function finiteSignal(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isRoutingScoreKey(value: string): value is GatewayRoutingScoreKey {
  return (
    value === 'priority' ||
    value === 'cost' ||
    value === 'latency' ||
    value === 'load' ||
    value === 'budgetHeadroom' ||
    value === 'health'
  );
}
