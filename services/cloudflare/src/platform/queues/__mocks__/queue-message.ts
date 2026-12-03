import { vi, type Mock } from 'vitest';

/**
 * A Cloudflare Queue message whose ack/retry hooks are vi mocks, so tests can
 * assert on call counts and invocation order. Structurally assignable to
 * `Message<T>` for consumer handlers.
 */
export interface QueueTestMessage<T> {
  readonly id: string;
  readonly timestamp: Date;
  readonly body: T;
  readonly attempts: number;
  readonly ack: Mock<() => void>;
  readonly retry: Mock<(options?: QueueRetryOptions) => void>;
}

/** Builds a single Cloudflare Queue message with vi-backed ack/retry hooks. */
export function queueMessage<T>(body: T): QueueTestMessage<T> {
  return {
    id: crypto.randomUUID(),
    timestamp: new Date(0),
    body,
    attempts: 1,
    ack: vi.fn<() => void>(),
    retry: vi.fn<(options?: QueueRetryOptions) => void>(),
  };
}

/** Builds a Cloudflare Queue batch for a consumer test. */
export function queueBatch<T>(
  queue: string,
  messages: ReadonlyArray<QueueTestMessage<T>>,
): MessageBatch<T> {
  return {
    queue,
    messages,
    metadata: {
      metrics: {
        backlogBytes: 0,
        backlogCount: messages.length,
      },
    },
    ackAll: vi.fn(),
    retryAll: vi.fn(),
  };
}
