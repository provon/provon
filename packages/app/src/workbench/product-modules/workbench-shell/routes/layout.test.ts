import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/api/origin', () => ({
  apiFetch: vi.fn(async (_fetch: unknown, _path: string, init?: RequestInit) => {
    void init;
    throw new Error('apiFetch unmocked');
  }),
}));
vi.mock('$lib/workspace/workspace-summary', async () => {
  const actual = await vi.importActual<typeof import('$lib/workspace/workspace-summary')>(
    '$lib/workspace/workspace-summary',
  );
  return {
    ...actual,
    WORKSPACE_DATA_DEPENDENCY: 'dep:workspace',
  };
});

import { apiFetch } from '$lib/api/origin';
import { load } from './layout';

const mockedApiFetch = vi.mocked(apiFetch);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function htmlResponse(body = '<!doctype html>'): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
}

function baseEvent(pathname = '/login'): Parameters<typeof load>[0] {
  return {
    depends: vi.fn(),
    fetch: vi.fn(),
    url: new URL(`https://provon.test${pathname}`),
  } as unknown as Parameters<typeof load>[0];
}

describe('workbench session layout load', () => {
  beforeEach(() => {
    mockedApiFetch.mockReset();
  });

  it('treats a null JSON session as anonymous', async () => {
    mockedApiFetch.mockResolvedValue(jsonResponse(null));
    const result = await load(baseEvent());
    expect(result).toEqual({ session: null, workspace: null });
  });

  it('resolves a valid session and workspace summary', async () => {
    mockedApiFetch.mockResolvedValue(
      jsonResponse({ user: { id: 'u_1', email: 'a@b.dev', organizations: [] } }),
    );
    const result = await load(baseEvent());
    expect(result.session?.user.id).toBe('u_1');
    expect(result.workspace).not.toBeNull();
  });

  it('redirects anonymous visitors away from protected paths', async () => {
    mockedApiFetch.mockResolvedValue(jsonResponse(null));
    await expect(load(baseEvent('/projects/example/dashboard'))).rejects.toMatchObject({
      status: 303,
      location: '/login?callbackUrl=%2Fprojects%2Fexample%2Fdashboard',
    });
  });

  it('falls back to anonymous when the response is an HTML SPA fallback', async () => {
    mockedApiFetch.mockResolvedValue(htmlResponse());
    const result = await load(baseEvent());
    expect(result).toEqual({ session: null, workspace: null });
  });

  it('falls back to anonymous when JSON is malformed', async () => {
    mockedApiFetch.mockResolvedValue(
      new Response('{broken', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const result = await load(baseEvent());
    expect(result).toEqual({ session: null, workspace: null });
  });

  it('falls back to anonymous on a 503 control-plane response', async () => {
    mockedApiFetch.mockResolvedValue(jsonResponse({ ready: false }, 503));
    const result = await load(baseEvent());
    expect(result).toEqual({ session: null, workspace: null });
  });

  it('falls back to anonymous when the network fetch fails', async () => {
    mockedApiFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const result = await load(baseEvent());
    expect(result).toEqual({ session: null, workspace: null });
  });
});
