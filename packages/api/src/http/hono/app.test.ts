import { describe, expect, it, vi } from 'vitest';
import { createBaseApp, type PendingResponseCookie } from './app.js';
import { ApiError } from './responses.js';
import { measureServerTiming } from './server-timing.js';

describe('createBaseApp', () => {
  it('returns the JSON 404 response', async () => {
    const response = await createBaseApp().request('/missing');

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: { code: 'NOT_FOUND', message: 'Route not found', details: {} },
    });
  });

  it('maps expected API errors without logging them as internal failures', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = createBaseApp();
    app.get('/conflict', () => {
      throw new ApiError(409, 'CONFLICT', 'Already exists', { field: 'name' });
    });

    const response = await app.request('/conflict');

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'CONFLICT',
        message: 'Already exists',
        details: { field: 'name' },
      },
    });
    expect(errorLog).not.toHaveBeenCalled();
    errorLog.mockRestore();
  });

  it('does not expose unexpected error messages', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = createBaseApp();
    app.get('/failure', () => {
      throw new Error('database password leaked');
    });

    const response = await app.request('/failure');

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: { code: 'INTERNAL', message: 'Internal Server Error', details: {} },
    });
    expect(errorLog).toHaveBeenCalledOnce();
    errorLog.mockRestore();
  });

  it('rejects cross-site cookie-authenticated mutations', async () => {
    const app = createBaseApp();
    app.post('/v1/projects/project_1/settings', (c) => c.json({ ok: true }));

    const response = await app.request('/v1/projects/project_1/settings', {
      method: 'POST',
      headers: {
        cookie: 'session=valid',
        origin: 'https://attacker.example',
        'sec-fetch-site': 'cross-site',
      },
    });

    expect(response.status).toBe(403);
  });

  it('allows credentialed browser requests from an explicitly trusted origin', async () => {
    const app = createBaseApp({
      trustedBrowserOrigins: ['https://app.example.test'],
    });
    app.post('/v1/projects/project_1/settings', (c) => c.json({ ok: true }));

    const response = await app.request('/v1/projects/project_1/settings', {
      method: 'POST',
      headers: {
        cookie: 'session=valid',
        origin: 'https://app.example.test',
        'sec-fetch-site': 'same-site',
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://app.example.test');
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('answers trusted CORS preflight without mounting a route', async () => {
    const app = createBaseApp({
      trustedBrowserOrigins: ['https://app.example.test'],
    });

    const response = await app.request('/v1/account', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://app.example.test',
        'access-control-request-method': 'PATCH',
        'access-control-request-headers': 'content-type',
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://app.example.test');
    expect(response.headers.get('access-control-allow-methods')).toContain('PATCH');
  });

  it('adds CORS headers to native route responses', async () => {
    const app = createBaseApp({
      trustedBrowserOrigins: ['https://app.example.test'],
    });
    app.get('/_workspace/session', () => Response.json(null));

    const response = await app.request('/_workspace/session', {
      headers: { origin: 'https://app.example.test' },
    });

    expect(response.headers.get('access-control-allow-origin')).toBe('https://app.example.test');
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    expect(response.headers.get('access-control-expose-headers')).toContain('server-timing');
  });

  it('exposes request timings through Server-Timing', async () => {
    const app = createBaseApp();
    app.get('/timed', async (c) => {
      await measureServerTiming(c, 'billing.lookup', async () => undefined);
      return c.json({ ok: true });
    });

    const response = await app.request('/timed');

    expect(response.headers.get('server-timing')).toMatch(/^total;dur=/);
    expect(response.headers.get('server-timing')).toContain('billing.lookup;dur=');
  });

  it('flushes pending response cookies from ordinary API requests', async () => {
    const resolved = new Map<Request, Promise<readonly PendingResponseCookie[]>>();
    const app = createBaseApp({ pendingResponseCookies: (request) => resolved.get(request) });
    app.get('/v1/account', (c) => {
      resolved.set(
        c.req.raw,
        Promise.resolve([
          {
            name: 'authjs.session-token',
            value: 'refreshed',
            options: { path: '/', httpOnly: true, sameSite: 'lax' as const },
          },
        ]),
      );
      return c.json({ ok: true });
    });

    const response = await app.request('/v1/account', {
      headers: { cookie: 'session=valid' },
    });

    expect(response.headers.get('set-cookie')).toContain(
      'authjs.session-token=refreshed; Path=/; HttpOnly; SameSite=Lax',
    );
  });

  it('leaves responses untouched when nothing was resolved for the request', async () => {
    const app = createBaseApp({ pendingResponseCookies: () => undefined });
    app.get('/v1/account', (c) => c.json({ ok: true }));

    const response = await app.request('/v1/account');

    expect(response.headers.get('set-cookie')).toBeNull();
  });
});
