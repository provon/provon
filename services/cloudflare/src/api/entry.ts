import type { ApiEnv } from '../env.js';
import { internalErrorResponse } from '../platform/error-response.js';
import { getApiRuntime } from './composition.js';

const handler: ExportedHandler<ApiEnv> = {
  async fetch(request: Request, env: ApiEnv, ctx: ExecutionContext): Promise<Response> {
    try {
      return await getApiRuntime(env).app.fetch(request, env, ctx);
    } catch (err) {
      return internalErrorResponse(err);
    }
  },
};

export default handler;
