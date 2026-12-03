import type { GatewayPlugin } from '@provon/gateway/request/pipeline';
import {
  resolveGatewayRequest,
  type GatewayRoutingResolver,
} from '@provon/gateway/routing/resolve';
import type { GatewayUpstreamResolver } from '@provon/gateway/routing/types';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import { jsonErrorResponse } from '../../http/hono/responses.js';
import { gatewayParsedRequest } from './parsed-request.js';

export function createGatewayRoutingPlugin(input: {
  opts: {
    upstreamResolver: GatewayUpstreamResolver;
    routingResolver?: GatewayRoutingResolver;
    providerRegistry?: GatewayProviderRegistry;
  };
}): GatewayPlugin {
  return {
    id: 'provon.routing',
    category: 'routing',
    version: 1,
    priority: 1000,
    phases: {
      route: async (ctx) => {
        if (!ctx.requestContext) throw new Error('Gateway request context is not available');
        const resolved = await resolveGatewayRequest({
          requestContext: ctx.requestContext,
          request: ctx.request,
          requestBodyText: ctx.requestBodyText,
          path: ctx.path,
          upstreamResolver: input.opts.upstreamResolver,
          routingResolver: input.opts.routingResolver,
          providerRegistry: input.opts.providerRegistry,
          parsedRequest: gatewayParsedRequest(input, ctx),
          runtimeSnapshot: ctx.runtimeSnapshot,
          runtimeHints: ctx.runtimeHints,
        });
        ctx.attempts = resolved.attempts;
        if (!resolved.attempts.length)
          return {
            kind: 'respond',
            response: jsonErrorResponse(
              404,
              'UPSTREAM_NOT_CONFIGURED',
              'no upstream configured for any provider matching the requested model',
            ),
          };
      },
    },
  };
}
