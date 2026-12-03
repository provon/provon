import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  measureServerTiming,
  recordServerTiming,
  serverTimingMiddleware,
} from './server-timing.js';

describe('server timing', () => {
  it('records measured and explicit durations with the automatic total', async () => {
    const app = new Hono();
    app.use('*', serverTimingMiddleware());
    app.get('/timed', async (c) => {
      await measureServerTiming(c, 'work', async () => undefined);
      recordServerTiming(c, 'cache;lookup', 2.5, 'hit "fast"');
      return c.json({ ok: true });
    });

    const response = await app.request('/timed');
    const header = response.headers.get('server-timing') ?? '';

    expect(header).toMatch(/^total;dur=/);
    expect(header).toContain('work;dur=');
    expect(header).toContain('cache_lookup;dur=2.5;desc="hit \\"fast\\""');
  });

  it('ignores recording outside a middleware scope', async () => {
    const app = new Hono();
    app.get('/untimed', (c) => {
      recordServerTiming(c, 'outside', 5);
      return c.json({ ok: true });
    });

    const response = await app.request('/untimed');

    expect(response.status).toBe(200);
    expect(response.headers.get('server-timing')).toBeNull();
  });
});
