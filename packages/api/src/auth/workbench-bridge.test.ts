import { describe, expect, it, vi } from 'vitest';
import { resolveRequestWorkspaceSession } from './request-workspace-session.js';
import {
  WORKBENCH_API_FETCH_PROPERTY,
  bridgeWorkbenchApiRequest,
  handleWorkbenchRequest,
  installWorkbenchSession,
  workbenchApiFetchBindingFromPlatform,
  type WorkbenchApiFetchBinding,
  type WorkbenchBridgeEvent,
} from './workbench-bridge.js';

describe('Workbench API bridge', () => {
  it('loads a session and reuses it for an in-process API request', async () => {
    const session = {
      user: {
        id: 'user_1',
        email: 'user@example.com',
        canCreateOrganizations: true,
        organizations: [],
      },
      expires: '2099-01-01T00:00:00.000Z',
    };
    const binding: WorkbenchApiFetchBinding = {
      fetch: vi.fn(async (request) =>
        new URL(request.url).pathname === '/_workspace/session'
          ? Response.json(session)
          : Response.json({ ok: true }),
      ),
    };
    const event = createEvent();
    installWorkbenchSession(event, { apiFetch: binding });

    await event.locals.auth?.();
    await bridgeWorkbenchApiRequest(
      event,
      new Request('http://localhost/v1/projects/project_1'),
      { apiFetch: binding },
      vi.fn(),
    );

    const forwarded = vi.mocked(binding.fetch).mock.calls[1]![0];
    expect(resolveRequestWorkspaceSession(forwarded)).toEqual(session.user);
    expect(forwarded.headers.get('cookie')).toBe('session=value');
  });

  it('owns protected-route session enforcement for every deployment Host', async () => {
    const event = createEvent();
    event.url = new URL('http://localhost/projects/project_1?tab=traces');
    event.request = new Request(event.url);
    const resolve = vi.fn(async () => new Response('page'));

    const response = await handleWorkbenchRequest(event, resolve, {
      apiFetch: { fetch: async () => Response.json(null) },
    });

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      'http://localhost/login?callbackUrl=%2Fprojects%2Fproject_1%3Ftab%3Dtraces',
    );
    expect(resolve).not.toHaveBeenCalled();
  });

  it('rewrites remote API requests with trusted public forwarding headers', async () => {
    const fetchImpl = vi.fn(async () => new Response('api'));
    const event = createEvent();

    await bridgeWorkbenchApiRequest(
      event,
      new Request('http://localhost/v1/projects', {
        method: 'POST',
        headers: { origin: 'http://localhost' },
      }),
      { apiOrigin: 'http://127.0.0.1:3001' },
      fetchImpl,
    );

    const forwarded = fetchImpl.mock.calls[0]![0];
    expect(forwarded.url).toBe('http://127.0.0.1:3001/v1/projects');
    expect(forwarded.headers.get('origin')).toBe('http://127.0.0.1:3001');
    expect(forwarded.headers.get('x-forwarded-host')).toBe('localhost');
    expect(forwarded.headers.get('x-forwarded-proto')).toBe('http');
  });

  it('projects API Set-Cookie headers through the Host cookie writer', async () => {
    const event = createEvent();
    const fetchImpl = vi.fn(async () =>
      Response.json(
        { redirectTo: '/' },
        { headers: { 'set-cookie': 'authjs.session-token=token; Path=/; HttpOnly' } },
      ),
    );

    await bridgeWorkbenchApiRequest(
      event,
      new Request('http://localhost/v1/auth/sessions', {
        method: 'POST',
      }),
      { apiOrigin: 'http://127.0.0.1:3001' },
      fetchImpl,
    );

    expect(event.cookies.set).toHaveBeenCalledWith(
      'authjs.session-token',
      'token',
      expect.objectContaining({ path: '/', httpOnly: true }),
    );
  });

  it('reads the Node in-process binding without a global Symbol carrier', () => {
    const binding: WorkbenchApiFetchBinding = {
      fetch: vi.fn(),
    };
    expect(
      workbenchApiFetchBindingFromPlatform({
        req: { [WORKBENCH_API_FETCH_PROPERTY]: binding },
      }),
    ).toBe(binding);
  });
});

function createEvent(): WorkbenchBridgeEvent {
  const url = new URL('http://localhost/projects');
  return {
    url,
    request: new Request(url, { headers: { cookie: 'session=value' } }),
    locals: {},
    cookies: {
      set: vi.fn(),
    },
  };
}
