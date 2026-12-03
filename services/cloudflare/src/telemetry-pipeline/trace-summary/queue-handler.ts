import { isTraceSummaryMaterializer } from '@provon/observability/trace-summary/materialization';
import {
  CloudflareTraceSummaryMaterializationQueue,
  isCloudflareTraceSummaryMaterializationMessage,
  type CloudflareTraceSummaryMaterializationMessage,
} from '../../platform/queues/trace-summary-materialization-queue.js';
import type { TelemetryPipelineEnv } from '../../env.js';
import { getTelemetryPipelineRuntime, type TelemetryPipelineRuntime } from '../composition.js';
import { drainTraceSummaryMaterialization } from './materialize.js';
import {
  retryUnknownQueueMessages,
  selectQueueMessages,
  type CloudflareQueueMessage,
} from '../queues/batch.js';

export async function handleTraceSummaryQueue(
  batch: MessageBatch<unknown>,
  env: TelemetryPipelineEnv,
): Promise<void> {
  const summary: CloudflareQueueMessage<CloudflareTraceSummaryMaterializationMessage>[] = [];
  const unknown: CloudflareQueueMessage<unknown>[] = [];
  for (const message of batch.messages) {
    if (isCloudflareTraceSummaryMaterializationMessage(message.body)) {
      summary.push(message as CloudflareQueueMessage<CloudflareTraceSummaryMaterializationMessage>);
    } else {
      unknown.push(message);
    }
  }

  retryUnknownQueueMessages(batch.queue, unknown);
  if (summary.length === 0) return;

  const runtime = await getTelemetryPipelineRuntime(env);
  const queue = runtime.traceSummaryMaterializationQueue;
  if (
    !(queue instanceof CloudflareTraceSummaryMaterializationQueue) ||
    !canRunTraceSummaryMaterialization(runtime)
  ) {
    throw new Error(
      'Telemetry summary queue delivered messages without a configured materialization runtime.',
    );
  }

  await drainTraceSummaryMaterialization(
    env,
    runtime,
    queue.consumer(selectQueueMessages(batch, summary)),
  );
}

function canRunTraceSummaryMaterialization(runtime: TelemetryPipelineRuntime): boolean {
  return (
    Boolean(runtime.traceSummaryMaterialization) ||
    isTraceSummaryMaterializer(runtime.stores.traceStore)
  );
}
