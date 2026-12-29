import { describe, expect, it, vi } from 'vitest';
import type { Context } from 'hono';
import { createBaseApp } from './app.js';
import {
  DEFAULT_API_BODY_LIMIT_BYTES,
  AUTH_PROTOCOL_BODY_LIMIT_BYTES,
  GUARD_BODY_LIMIT_BYTES,
  TASK_MESSAGE_BODY_LIMIT_BYTES,
  bodyLimitForRoute,
  capRequestBody,
} from './body-limit.js';

function streamingRequest(path: string, bodyBytes: number): Request {
  const chunkSize = 256 * 1024;
  const chunks: Uint8Array[] = [];
  for (let remaining = bodyBytes; remaining > 0; remaining -= chunkSize)
    chunks.push(new Uint8Array(Math.min(chunkSize, remaining)));
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index++];
      if (!chunk) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
    },
  });
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    duplex: 'half',
  };
  return new Request(`https://example.test${path}`, init);
}

describe('API request body limits', () => {
  it('caps core /v1 request bodies before route handlers parse them', async () => {
    const handler = vi.fn(async (c: Context) => c.json({ body: await c.req.json() }));
    const app = createBaseApp();
    app.post('/v1/control', handler);

    const response = await app.request('/v1/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: 'x'.repeat(DEFAULT_API_BODY_LIMIT_BYTES + 1) }),
    });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'PAYLOAD_TOO_LARGE' },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('rebuilds accepted core requests so existing request.json() code still works', async () => {
    const handler = vi.fn(async (c: Context) => c.json({ body: await c.req.json() }));
    const app = createBaseApp();
    app.post('/v1/control', handler);

    const response = await app.request('/v1/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: 'ok' }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ body: { value: 'ok' } });
    expect(handler).toHaveBeenCalledOnce();
  });

  it('caps public API request bodies', async () => {
    const handler = vi.fn(async (c: Context) => c.json({ body: await c.req.json() }));
    const app = createBaseApp();
    app.post('/v1/model-prices', handler);

    const response = await app.request('/v1/model-prices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: 'x'.repeat(DEFAULT_API_BODY_LIMIT_BYTES + 1) }),
    });

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(['/v1/traces', '/v1/logs', '/v1/metrics'])(
    'leaves OTLP ingestion limits to the telemetry routes for %s',
    async (path) => {
      const handler = vi.fn((c: Context) => c.json({ ok: true }));
      const app = createBaseApp();
      app.post(path, handler);

      const response = await app.request(path, {
        method: 'POST',
        body: 'x'.repeat(DEFAULT_API_BODY_LIMIT_BYTES + 1),
      });

      expect(response.status).toBe(200);
      expect(handler).toHaveBeenCalledOnce();
    },
  );

  it('caps the guard route at 512 KiB', async () => {
    const handler = vi.fn((c: Context) => c.json({ ok: true }));
    const app = createBaseApp();
    app.post('/v1/projects/project_1/guard', handler);

    const response = await app.request('/v1/projects/project_1/guard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: 'x'.repeat(GUARD_BODY_LIMIT_BYTES - 32) }),
    });

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it('rejects a guard body over 512 KiB', async () => {
    const handler = vi.fn((c: Context) => c.json({ ok: true }));
    const app = createBaseApp();
    app.post('/v1/projects/project_1/guard', handler);

    const response = await app.request('/v1/projects/project_1/guard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'x'.repeat(GUARD_BODY_LIMIT_BYTES + 1),
    });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'PAYLOAD_TOO_LARGE' },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects an unterminated guard body over 512 KiB without content-length', async () => {
    const handler = vi.fn((c: Context) => c.json({ ok: true }));
    const app = createBaseApp();
    app.post('/v1/projects/project_1/guard', handler);

    const request = streamingRequest('/v1/projects/project_1/guard', GUARD_BODY_LIMIT_BYTES + 1);
    expect(request.headers.get('content-length')).toBeNull();

    const response = await app.request(request);

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'PAYLOAD_TOO_LARGE' },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('accepts an unterminated guard body of exactly 512 KiB without content-length', async () => {
    const handler = vi.fn((c: Context) => c.json({ ok: true }));
    const app = createBaseApp();
    app.post('/v1/projects/project_1/guard', handler);

    const request = streamingRequest('/v1/projects/project_1/guard', GUARD_BODY_LIMIT_BYTES);
    expect(request.headers.get('content-length')).toBeNull();

    const response = await app.request(request);

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it('selects route-owned, default, and exempt body limits by path', () => {
    const limitFor = (path: string) =>
      bodyLimitForRoute(new Request(`https://example.test${path}`, { method: 'POST' }));

    expect(limitFor('/v1/guard')).toBe(GUARD_BODY_LIMIT_BYTES);
    expect(limitFor('/v1/projects/project_1/guard')).toBe(GUARD_BODY_LIMIT_BYTES);
    expect(limitFor('/v1/projects/project_1/tasks')).toBe(TASK_MESSAGE_BODY_LIMIT_BYTES);
    for (const suffix of [
      'comments',
      'request-changes',
      'continue',
      'questions/question_1/answer',
    ]) {
      expect(limitFor(`/v1/projects/project_1/tasks/task_1/${suffix}`)).toBe(
        TASK_MESSAGE_BODY_LIMIT_BYTES,
      );
    }
    expect(limitFor('/v1/control')).toBe(DEFAULT_API_BODY_LIMIT_BYTES);
    expect(limitFor('/v1/traces')).toBeNull();
  });

  it('caps AuthJS protocol request bodies', async () => {
    const handler = vi.fn(async (c: Context) => c.text(await c.req.text()));
    const app = createBaseApp();
    app.post('/auth/callback/credentials', handler);

    const response = await app.request('/auth/callback/credentials', {
      method: 'POST',
      body: 'x'.repeat(AUTH_PROTOCOL_BODY_LIMIT_BYTES + 1),
    });

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  it('reconstructs bounded requests after direct body reads', async () => {
    const request = new Request('https://example.test/v1/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: 'ok' }),
    });

    const bounded = await capRequestBody(request, { maxBytes: 1024 });

    expect(bounded).toBeInstanceOf(Request);
    await expect((bounded as Request).json()).resolves.toEqual({ value: 'ok' });
  });
});
