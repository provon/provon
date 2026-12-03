import { WorkerEntrypoint } from 'cloudflare:workers';
import type { McpEnv } from '../env.js';
import { getMcpWorkerRuntime } from './composition.js';
import { handleMcpRuntimeRequest } from './runtime-service.js';
export { McpRuntimeStateDurableObject } from './state/runtime-state-do.js';

export default {
  async fetch(request: Request, env: McpEnv, ctx: ExecutionContext): Promise<Response> {
    const runtime = getMcpWorkerRuntime(env);
    return runtime.pool.runWithinRequestContext(ctx, async () =>
      runtime.deployment.app.fetch(request, env, ctx),
    );
  },
};

/**
 * Service-binding entrypoint for the API Worker.
 *
 * The API Worker binds this as `PROVON_MCP` and calls the RPC surface
 * (see `runtime-service.ts`). The default `fetch` handler above serves the
 * public streamable-HTTP ingress.
 */
export class McpRuntimeEntrypoint extends WorkerEntrypoint<McpEnv> {
  override async fetch(request: Request): Promise<Response> {
    const runtime = getMcpWorkerRuntime(this.env);
    return runtime.pool.runWithinRequestContext(this.ctx, async () =>
      handleMcpRuntimeRequest(request, runtime),
    );
  }
}
