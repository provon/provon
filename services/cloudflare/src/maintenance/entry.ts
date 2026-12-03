import type { MaintenanceEnv } from '../env.js';
import { handleMaintenance } from './handler.js';
import { handleUsageAggregateRebuild } from './usage-rebuild.js';

const handler: ExportedHandler<MaintenanceEnv> = {
  fetch(request, env): Response | Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') {
      return new Response('healthz: ok\n', {
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': 'text/plain; charset=utf-8',
        },
      });
    }
    if (url.pathname === '/admin/usage-aggregates/rebuild' && request.method === 'POST') {
      return handleUsageAggregateRebuild(request, env);
    }
    return new Response('Not found', { status: 404 });
  },
  async scheduled(event, env): Promise<void> {
    return handleMaintenance(event, env);
  },
};

export default handler;
