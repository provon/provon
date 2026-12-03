import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('synthetic runtime test entry queue consumer in workerd', () => {
  it('delivers a queue message to the configured consumer', async () => {
    await env.PROVON_TEST_QUEUE.send({ kind: 'integration', value: 42 });

    const stored = await waitFor(async () => env.PROVON_GATEWAY_CACHE.get('queue:last'));
    expect(JSON.parse(stored)).toMatchObject({
      body: { kind: 'integration', value: 42 },
      attempts: 1,
    });
  });
});

async function waitFor<T>(read: () => Promise<T | null>, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for local binding state`);
}
