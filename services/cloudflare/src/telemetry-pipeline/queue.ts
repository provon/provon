import type { TelemetryPipelineEnv } from '../env.js';
import { handleGatewayTelemetryQueue } from './gateway-telemetry/queue-handler.js';
import { handleIngestQueue } from './ingest/queue-handler.js';
import { resolveTelemetryQueueRole } from './queues/names.js';
import { handleTraceSummaryQueue } from './trace-summary/queue-handler.js';

export function handleTelemetryPipelineQueue(
  batch: MessageBatch<unknown>,
  env: TelemetryPipelineEnv,
): Promise<void> {
  switch (resolveTelemetryQueueRole(batch.queue, env)) {
    case 'ingest':
      return handleIngestQueue(batch, env);
    case 'gateway-telemetry':
      return handleGatewayTelemetryQueue(batch, env);
    case 'telemetry-summary':
      return handleTraceSummaryQueue(batch, env);
    default:
      throw new Error(`Unknown Cloudflare queue: ${batch.queue}`);
  }
}
