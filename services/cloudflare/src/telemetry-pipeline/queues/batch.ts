import type {
  CloudflareMessageBatch,
  CloudflareQueueMessage,
} from '../../platform/queues/queue-message.js';

export type { CloudflareQueueMessage } from '../../platform/queues/queue-message.js';

export function selectQueueMessages<T>(
  batch: MessageBatch<unknown>,
  messages: readonly CloudflareQueueMessage<T>[],
): CloudflareMessageBatch<T> {
  return {
    ...batch,
    messages,
  };
}

export function queueMessageRetryDelaySeconds(attempts: number): number {
  return Math.min(2 ** (Math.max(1, Math.floor(attempts)) - 1), 60);
}

export function retryUnknownQueueMessages(
  queue: string,
  messages: readonly CloudflareQueueMessage<unknown>[],
): void {
  for (const message of messages) {
    message.retry({ delaySeconds: queueMessageRetryDelaySeconds(message.attempts ?? 1) });
  }
  if (messages.length > 0) {
    console.error('[provon.worker.queue] unknown messages', {
      queue,
      messages: messages.length,
    });
  }
}
