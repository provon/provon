import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  signInToWorkspaceWithPassword,
  signOutOfWorkspace,
  startWorkspaceAuthProvider,
} from './workspace-auth-client';

const windowStub = {
  location: {
    href: 'https://app.example.test/login',
  },
};
const documentStub = {
  cookie: '',
};

describe('workspace auth client', () => {
  beforeEach(() => {
    windowStub.location.href = 'https://app.example.test/login';
    documentStub.cookie = '';
    vi.stubGlobal('window', windowStub);
    vi.stubGlobal('document', documentStub);
    vi.stubGlobal('location', windowStub.location);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('starts a provider through the Provon auth contract', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ redirectTo: 'https://accounts.google.com/o/oauth2/v2/auth' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await startWorkspaceAuthProvider(
      {
        id: 'google',
        name: 'Google',
        canLinkAccount: true,
      },
      {
        callbackUrl: '/settings/account/security?connected=1',
      },
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/v1/auth/providers/google/authorizations');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      callbackUrl: '/settings/account/security?connected=1',
    });
    expect(windowStub.location.href).toBe('https://accounts.google.com/o/oauth2/v2/auth');
  });

  it('signs in with credentials from the browser and consumes the validated same-origin redirect', async () => {
    const fetchMock = vi.fn(async () => Response.json({ redirectTo: 'https://app.example.test/' }));
    vi.stubGlobal('fetch', fetchMock);

    await signInToWorkspaceWithPassword({
      email: 'user@example.com',
      password: 'password-value',
      callbackUrl: '//attacker.example/projects',
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/v1/auth/sessions');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      credentials: 'include',
      method: 'POST',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      email: 'user@example.com',
      password: 'password-value',
      callbackUrl: '/',
    });
    expect(documentStub.cookie).toContain('provon_last_auth=email');
    expect(windowStub.location.href).toBe('https://app.example.test/');
  });

  it('falls back to the safe local callback when the credential redirect is external', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ redirectTo: 'https://attacker.example/projects' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await signInToWorkspaceWithPassword({
      email: 'user@example.com',
      password: 'password-value',
    });

    expect(windowStub.location.href).toBe('/');
  });

  it('signs out through the Provon auth contract and validates callback input', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ redirectTo: 'https://app.example.test/login' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      signOutOfWorkspace({ callbackUrl: '//attacker.example/sign-in' }),
    ).resolves.toEqual({
      ok: true,
      redirectTo: '/login',
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/v1/auth/session');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'DELETE' });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      callbackUrl: '/login',
    });
  });

  it('returns a typed API failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: 'AUTH_FAILED',
              message: 'Unable to sign out.',
              details: {},
            },
          },
          { status: 502 },
        ),
      ),
    );

    await expect(signOutOfWorkspace()).resolves.toEqual({
      ok: false,
      error: 'Unable to sign out.',
    });
  });

  it('lets the desktop host confirm and clean up before signing out', async () => {
    const fetchMock = vi.fn(async () => Response.json({ redirectTo: '/login' }));
    vi.stubGlobal('fetch', fetchMock);
    const prepareSignOut = vi.fn(async () => false);
    (windowStub as { provonDesktop?: unknown }).provonDesktop = {
      openAgentManager: () => undefined,
      prepareSignOut,
    };
    try {
      await expect(signOutOfWorkspace()).resolves.toEqual({
        ok: false,
        error: 'Sign out cancelled.',
        cancelled: true,
      });
      expect(prepareSignOut).toHaveBeenCalledOnce();
      expect(fetchMock).not.toHaveBeenCalled();

      prepareSignOut.mockResolvedValue(true);
      await expect(signOutOfWorkspace()).resolves.toEqual({ ok: true, redirectTo: '/login' });
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      delete (windowStub as { provonDesktop?: unknown }).provonDesktop;
    }
  });
});
