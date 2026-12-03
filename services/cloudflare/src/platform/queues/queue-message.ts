/**
 * Shared shapes for Cloudflare Queue producers and batch consumers.
 *
 * Declared structurally rather than importing `Queue<T>`/`Message<T>` wholesale
 * so queue adapters stay testable without a workerd runtime.
 */
export type CloudflareQueueBinding<T> = Pick<Queue<T>, 'send'>;

/**
 * Minimal shape of a Cloudflare Queue message handed to the consumer.
 *
 * The full type lives in `@cloudflare/workers-types` as `Message<T>`.
 */
export type CloudflareQueueMessage<T> = Pick<
  Message<T>,
  'id' | 'body' | 'attempts' | 'ack' | 'retry'
>;

export interface CloudflareMessageBatch<T> {
  readonly messages: ReadonlyArray<CloudflareQueueMessage<T>>;
}

/** Exponential backoff, clamped so a poisoned message cannot stall a queue. */
export function retryDelaySeconds(
  attempts: number,
  baseSeconds: number,
  maxSeconds: number,
): number {
  return Math.min(baseSeconds * 2 ** Math.max(0, attempts - 1), maxSeconds);
}
