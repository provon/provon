import type { WebhookService } from '@provon/api/webhooks/service';
import type { BackgroundRuntimeConfig } from '../config/environment.js';
import {
  startPeriodicTask,
  type PeriodicTaskHandle,
  type PeriodicTaskLease,
} from './scheduler/periodic-task.js';

/**
 * Drains due webhook deliveries. The service persists every attempt and its
 * backoff, so a tick only needs to call processDue; the coordinator lease
 * keeps multiple Node processes from delivering the same row concurrently.
 */
export function startWebhookDeliveryLoop(
  service: Pick<WebhookService, 'processDue'> | undefined,
  config: BackgroundRuntimeConfig['webhookDelivery'],
  lease?: PeriodicTaskLease,
): PeriodicTaskHandle | null {
  if (!service || config.intervalMs === 0) return null;
  return startPeriodicTask({
    intervalMs: config.intervalMs,
    runImmediately: true,
    onErrorLabel: '[webhook-delivery] tick failed',
    ...(lease ? { lease } : {}),
    tick: async () => {
      await service.processDue(config.batchSize);
    },
  });
}
