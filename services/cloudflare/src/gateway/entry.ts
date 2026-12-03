import { WorkerEntrypoint } from 'cloudflare:workers';
import type { GatewayEnv } from '../env.js';
import { internalErrorResponse } from '../platform/error-response.js';
import { getGatewayRuntime } from './composition.js';
import { GatewayUsageStateDurableObject } from './state/usage-state.js';
import { GatewayTargetStateDurableObject } from './state/target-state.js';
import { handleGatewayRuntimeRequest } from './model-service.js';

export { GatewayTargetStateDurableObject, GatewayUsageStateDurableObject };

const handler: ExportedHandler<GatewayEnv> = {
  async fetch(request: Request, env: GatewayEnv, ctx: ExecutionContext): Promise<Response> {
    try {
      const runtime = await getGatewayRuntime(env);
      return runtime.app.fetch(request, env, ctx);
    } catch (err) {
      return internalErrorResponse(err);
    }
  },
};

export default handler;

export class GatewayRuntimeEntrypoint extends WorkerEntrypoint<GatewayEnv> {
  override async fetch(request: Request): Promise<Response> {
    try {
      return await handleGatewayRuntimeRequest(request, this.env, this.ctx);
    } catch (err) {
      return internalErrorResponse(err);
    }
  }
}
