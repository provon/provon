import type { DiagnosticsEnv } from '../env.js';
import { handleDiagnosticsQueue } from './queue-handler.js';
import { getDiagnosticsRuntime } from './composition.js';

export { DiagnosticsCoordinatorDurableObject } from './coordinator.js';

const handler: ExportedHandler<DiagnosticsEnv> = {
  fetch(request): Response {
    const url = new URL(request.url);
    if (url.pathname !== '/healthz') {
      return new Response('Not found', { status: 404 });
    }
    return new Response('healthz: ok\n', {
      headers: {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
      },
    });
  },
  async queue(batch, env): Promise<void> {
    return handleDiagnosticsQueue(batch, await getDiagnosticsRuntime(env));
  },
};

export default handler;
