import type { TelemetryPipelineEnv } from '../env.js';
import { handleTelemetryPipelineQueue } from './queue.js';
import {
  handleQueueExhaustionReplayRequest,
  QUEUE_EXHAUSTION_REPLAY_PATH,
} from './queue-exhaustion/replay-http.js';

const handler: ExportedHandler<TelemetryPipelineEnv> = {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === QUEUE_EXHAUSTION_REPLAY_PATH) {
      return handleQueueExhaustionReplayRequest(request, env);
    }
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
    return handleTelemetryPipelineQueue(batch, env);
  },
};

export default handler;
