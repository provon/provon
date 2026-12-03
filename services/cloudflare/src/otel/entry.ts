import { WorkerEntrypoint } from 'cloudflare:workers';
import type { OtlpEnv } from '../env.js';
import { internalErrorResponse } from '../platform/error-response.js';
import { getOtlpRuntime } from './composition.js';

export default class OtlpWorkerEntrypoint extends WorkerEntrypoint<OtlpEnv> {
  override async fetch(request: Request): Promise<Response> {
    try {
      const runtime = await getOtlpRuntime(this.env);
      return runtime.app.fetch(request, this.env, this.ctx);
    } catch (err) {
      return internalErrorResponse(err);
    }
  }
}
