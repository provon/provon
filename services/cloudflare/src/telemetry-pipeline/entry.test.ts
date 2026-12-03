import { describe, expect, it } from 'vitest';
import handler from './entry.js';

describe('telemetry pipeline entry routes', () => {
  it('serves the healthz probe', async () => {
    const response = await handler.fetch(new Request('https://pipeline/healthz'), {} as never);
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain('healthz: ok');
  });

  it('does not expose the internal replay route without credentials', async () => {
    const response = await handler.fetch(
      new Request('https://pipeline/internal/queue-exhaustion/replay', {
        method: 'POST',
        body: '{}',
      }),
      { PROVON_AUTH_SECRET: 'secret' } as never,
    );
    expect(response.status).toBe(401);
  });

  it('delegates authenticated replay requests to the internal handler', async () => {
    const response = await handler.fetch(
      new Request('https://pipeline/internal/queue-exhaustion/replay', {
        method: 'POST',
        headers: { Authorization: 'Bearer secret' },
        body: '{}',
      }),
      { PROVON_AUTH_SECRET: 'secret' } as never,
    );
    expect(response.status).toBe(503);
  });

  it('returns 404 for unknown fetch routes', async () => {
    const response = await handler.fetch(new Request('https://pipeline/unknown'), {} as never);
    expect(response.status).toBe(404);
  });
});
