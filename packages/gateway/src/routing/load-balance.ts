export type GatewayLoadBalanceStrategy = 'round-robin' | 'random';

export interface GatewayLoadBalancePolicy {
  enabled: boolean;
  /** How additional API keys for this provider are ordered across requests. */
  strategy: GatewayLoadBalanceStrategy;
}

/**
 * Distributes requests across multiple equivalent upstream credentials/targets.
 *
 * The balancer rotates a list so each request begins at a different index,
 * yielding both load distribution and an ordered fallback chain. `round-robin`
 * advances a process-local per-key counter across requests; `random` is
 * stateless. Deployments that need cross-instance fairness can inject their own
 * implementation, but a single in-memory instance is sufficient for
 * single-process deployments.
 */
export class GatewayLoadBalancer {
  private readonly counters = new Map<string, number>();

  constructor(private readonly random: () => number = Math.random) {}

  /**
   * Returns the items reordered according to the policy. When load balancing is
   * disabled or there is at most one item, the original order is preserved.
   */
  order<T>(key: string, items: readonly T[], policy: GatewayLoadBalancePolicy | undefined): T[] {
    if (items.length <= 1 || !policy?.enabled) return [...items];
    const start = this.startIndex(key, items.length, policy.strategy);
    return [...items.slice(start), ...items.slice(0, start)];
  }

  private startIndex(key: string, length: number, strategy: GatewayLoadBalancePolicy['strategy']) {
    if (strategy === 'random') {
      return Math.min(length - 1, Math.max(0, Math.floor(this.random() * length)));
    }
    const next = this.counters.get(key) ?? 0;
    this.counters.set(key, next + 1);
    return next % length;
  }
}
