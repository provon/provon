import { isApiKeyAccessRestricted } from '@provon/auth/request-context';
import type { GatewayPlugin } from '@provon/gateway/request/pipeline';
import {
  requireApiKeyCapability,
  resolveRequestContext,
} from '../../auth/request-authorization.js';
import { jsonErrorResponse } from '../../http/hono/responses.js';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';

export function createRequestContextPlugin(input: GatewayServiceRequestInput): GatewayPlugin {
  return {
    id: 'provon.request-context',
    category: 'system',
    version: 1,
    priority: 1000,
    phases: {
      request_context: async (ctx) => {
        const requestContext = await resolveRequestContext(
          input.authResolver,
          ctx.request,
          undefined,
          input.runBackgroundTask,
        );
        if (requestContext instanceof Response)
          return { kind: 'respond', response: requestContext };
        const capabilityError = requireApiKeyCapability(requestContext, 'gateway:invoke');
        if (capabilityError) return { kind: 'respond', response: capabilityError };
        ctx.requestContext = requestContext;
      },
      preflight: (ctx) => {
        if (ctx.requestContext && isApiKeyAccessRestricted(ctx.requestContext.actor)) {
          return {
            kind: 'respond',
            response: jsonErrorResponse(
              429,
              'INGESTION_SUSPENDED',
              'project ingestion is suspended',
            ),
          };
        }
      },
    },
  };
}
