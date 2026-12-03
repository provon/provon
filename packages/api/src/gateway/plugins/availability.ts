import type { GatewayPlugin } from '@provon/gateway/request/pipeline';
import { jsonErrorResponse } from '../../http/hono/responses.js';

export function createAvailabilityPlugin(): GatewayPlugin {
  return {
    id: 'provon.availability',
    category: 'system',
    version: 1,
    priority: 1000,
    phases: {
      preflight: async (ctx) => {
        if (ctx.runtimeSnapshot?.enabled === false) {
          return {
            kind: 'respond',
            response: jsonErrorResponse(
              503,
              'GATEWAY_PAUSED',
              'gateway is paused for this project',
            ),
          };
        }
      },
    },
  };
}
