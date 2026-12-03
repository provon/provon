import type { CloudflareMessageBatch } from '../../platform/queues/queue-message.js';
import {
  isGatewayTelemetryQueueMessage,
  type GatewayTelemetryQueueMessage,
} from '@provon/gateway/telemetry/queue';
import type { TelemetryPipelineEnv } from '../../env.js';
import {
  retryUnknownQueueMessages,
  selectQueueMessages,
  type CloudflareQueueMessage,
} from '../queues/batch.js';
import { writeGatewayTelemetryFromQueue } from './writer.js';
import { CloudflareGatewayTelemetryQueueConsumer } from '../../platform/queues/gateway-telemetry-queue.js';
import {
  buildGatewayExhaustionSink,
  resolveExhaustionManifestStore,
} from '../queue-exhaustion/factories.js';

export async function handleGatewayTelemetryQueue(
  batch: MessageBatch<unknown>,
  env: TelemetryPipelineEnv,
): Promise<void> {
  const telemetry: CloudflareQueueMessage<GatewayTelemetryQueueMessage>[] = [];
  const unknown: CloudflareQueueMessage<unknown>[] = [];
  for (const message of batch.messages) {
    if (isGatewayTelemetryQueueMessage(message.body)) {
      telemetry.push(message as CloudflareQueueMessage<GatewayTelemetryQueueMessage>);
    } else {
      unknown.push(message);
    }
  }

  retryUnknownQueueMessages(batch.queue, unknown);
  await writeGatewayTelemetryBatch(selectQueueMessages(batch, telemetry), env);
}

async function writeGatewayTelemetryBatch(
  batch: CloudflareMessageBatch<GatewayTelemetryQueueMessage>,
  env: TelemetryPipelineEnv,
): Promise<void> {
  const sink = gatewayExhaustionSink(env);
  const consumer = new CloudflareGatewayTelemetryQueueConsumer(batch, ...(sink ? [{ sink }] : []));
  await consumer.consume(async (message) => {
    await writeGatewayTelemetryFromQueue(env, message);
  });
}

function gatewayExhaustionSink(env: TelemetryPipelineEnv) {
  return buildGatewayExhaustionSink(env, resolveExhaustionManifestStore(env));
}
