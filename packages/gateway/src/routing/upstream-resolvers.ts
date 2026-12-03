import type { GatewayUpstream, GatewayUpstreamResolver } from './types.js';

export function composeGatewayUpstreamResolvers(
  resolvers: readonly GatewayUpstreamResolver[],
): GatewayUpstreamResolver {
  return async (input) => {
    const upstreams: GatewayUpstream[] = [];
    for (const resolver of resolvers) {
      const resolved = await resolver(input);
      if (!resolved) continue;
      upstreams.push(...(Array.isArray(resolved) ? resolved : [resolved]));
    }
    return upstreams;
  };
}
