import { describe, expect, it } from 'vitest';
import { createGatewayRealtimeUpgradeHandler } from './gateway-realtime.js';

describe('gateway realtime upgrade handler lifecycle', () => {
  it('gracefully closes the server and exposes a terminate path for shutdown deadlines', async () => {
    const handler = createGatewayRealtimeUpgradeHandler({});

    await expect(handler.close()).resolves.toBeUndefined();
    expect(() => handler.terminate()).not.toThrow();
  });

  it('terminate drops any owned clients without throwing when none are connected', () => {
    const handler = createGatewayRealtimeUpgradeHandler({ routes: undefined });

    expect(() => handler.terminate()).not.toThrow();
    return expect(handler.close()).resolves.toBeUndefined();
  });
});
