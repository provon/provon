import type { ChecksEnv } from '../env.js';
import { handleChecksQueue } from './queue-handler.js';
import { getChecksRuntime } from './composition.js';

export { ChecksCoordinatorDurableObject } from './coordinator.js';

const handler: ExportedHandler<ChecksEnv> = {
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
    return handleChecksQueue(batch, await getChecksRuntime(env));
  },
};

export default handler;
