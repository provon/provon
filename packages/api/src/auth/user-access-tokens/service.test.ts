import {
  PROVON_CLI_CLIENT_ID,
  PROVON_DESKTOP_CLIENT_ID,
  createPkceChallenge,
  type OAuthGrantStore,
} from '@provon/auth/oauth/grant-store';
import type { SessionUser } from '@provon/tenancy/session-user';
import { describe, expect, it, vi } from 'vitest';
import { createDesktopSessionIssuer } from '../desktop-session.js';
import { UserAccessTokenService } from './service.js';

const VERIFIER = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~';

describe('UserAccessTokenService', () => {
  it('offers every project the user can access as a default context', async () => {
    const store = userAccessTokenStore();
    const service = new UserAccessTokenService({ store, now: () => 1_000 });
    const url = await authorizationUrl('project_member');

    const response = await service.authorizeForSessionUser(sessionUser(), url, new Request(url));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<option value="project_owner">Owner project</option>');
    expect(html).toContain('<option value="project_member" selected>Member project</option>');
    expect(html).toContain('act as your user and follow your current project roles');
    expect(html).toContain('Signed in as <strong>user@example.com</strong>');
    expect(html).toContain('Not you? Use a different account');
  });

  it('rejects clients that are not registered by the server', async () => {
    const store = userAccessTokenStore();
    const service = new UserAccessTokenService({ store, now: () => 1_000 });
    const url = await authorizationUrl();
    url.searchParams.set('client_id', 'unregistered-client');

    const response = await service.authorizeForSessionUser(sessionUser(), url, new Request(url));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_client' });
    expect(store.createAuthorizationCode).not.toHaveBeenCalled();
  });

  it('creates a hashed one-time code and redirects to the loopback callback', async () => {
    const store = userAccessTokenStore();
    const service = new UserAccessTokenService({ store, now: () => 1_000 });
    const url = await authorizationUrl();
    const request = new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        redirect_uri: 'http://127.0.0.1:4123/callback',
        state: 'abcdefghijklmnop',
        client_id: PROVON_CLI_CLIENT_ID,
        code_challenge: await createPkceChallenge(VERIFIER),
        code_challenge_method: 'S256',
        default_project_id: 'project_member',
      }),
    });

    const response = await service.authorizeForSessionUser(sessionUser(), url, request);
    const location = new URL(response.headers.get('location')!);

    expect(response.status).toBe(303);
    expect(location.origin + location.pathname).toBe('http://127.0.0.1:4123/callback');
    expect(location.searchParams.get('state')).toBe('abcdefghijklmnop');
    expect(location.searchParams.get('code')).toMatch(/^uac_provon_/);
    expect(store.createAuthorizationCode).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        defaultProjectId: 'project_member',
        codeHash: expect.not.stringContaining('uac_provon_'),
        expiresAt: 301_000,
      }),
    );
  });

  it('exchanges an authorization code for rotating user credentials', async () => {
    const store = userAccessTokenStore({
      exchangeAuthorizationCode: vi.fn(async () => ({
        userId: 'user_1',
        defaultProjectId: 'project_member',
      })),
    });
    const service = new UserAccessTokenService({ store, now: () => 1_000 });
    const response = await service.exchangeToken(
      formRequest('/v1/auth/user-access/token', {
        grant_type: 'authorization_code',
        code: 'uac_provon_code',
        redirect_uri: 'http://127.0.0.1:4123/callback',
        code_verifier: VERIFIER,
      }),
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body['access_token']).toMatch(/^uat_provon_/);
    expect(body['refresh_token']).toMatch(/^urt_provon_/);
    expect(body['expires_in']).toBe(900);
    expect(body['default_project_id']).toBe('project_member');
    expect(store.exchangeAuthorizationCode).toHaveBeenCalledWith(
      expect.objectContaining({
        codeHash: expect.any(String),
        clientId: PROVON_CLI_CLIENT_ID,
        redirectUri: 'http://127.0.0.1:4123/callback',
        codeChallenge: await createPkceChallenge(VERIFIER),
      }),
    );
  });

  it('rejects a replayed refresh token without issuing credentials', async () => {
    const store = userAccessTokenStore({
      rotateRefreshToken: vi.fn(async () => ({ status: 'reused' as const })),
    });
    const service = new UserAccessTokenService({ store, now: () => 1_000 });

    const response = await service.exchangeToken(
      formRequest('/v1/auth/user-access/token', {
        grant_type: 'refresh_token',
        refresh_token: 'urt_provon_replayed',
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_grant' });
  });

  it('authorizes the desktop client without a consent page or project selection', async () => {
    const store = userAccessTokenStore();
    const service = new UserAccessTokenService({
      store,
      now: () => 1_000,
      desktopHandoff: {
        loadUser: vi.fn(async () => null),
        sessionIssuer: { issue: vi.fn(async () => ({ setCookie: '' })) },
      },
    });
    const url = await desktopAuthorizationUrl();

    const response = await service.authorizeForSessionUser(
      { ...sessionUser(), organizations: [] },
      url,
      new Request(url),
    );
    const location = new URL(response.headers.get('location')!);
    expect(response.status).toBe(303);
    expect(location.origin + location.pathname).toBe('http://127.0.0.1:4123/callback');
    expect(location.searchParams.get('code')).toMatch(/^uac_provon_/);
    expect(location.searchParams.get('state')).toBe('abcdefghijklmnop');
    expect(store.createAuthorizationCode).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        clientId: PROVON_DESKTOP_CLIENT_ID,
        defaultProjectId: null,
        codeHash: expect.not.stringContaining('uac_provon_'),
        expiresAt: 301_000,
      }),
    );

    const submission = await service.authorizeForSessionUser(
      sessionUser(),
      url,
      await desktopSubmissionRequest(),
    );
    expect(submission.status).toBe(303);
  });

  it('exchanges a desktop authorization code for a Workbench session cookie', async () => {
    const consumeAuthorizationCode = vi.fn(async () => ({
      userId: 'user_1',
      defaultProjectId: null,
    }));
    const store = userAccessTokenStore({ consumeAuthorizationCode });
    const sessionIssuer = {
      issue: vi.fn(async () => ({ setCookie: '__Secure-authjs.session-token=sealed; Path=/' })),
    };
    const loadUser = vi.fn(async () => ({
      id: 'user_1',
      email: 'user@example.com',
      name: 'User',
      emailVerified: 1,
      image: null,
    }));
    const service = new UserAccessTokenService({
      store,
      now: () => 1_000,
      desktopHandoff: { loadUser, sessionIssuer },
    });
    const url = await desktopAuthorizationUrl();
    const redirect = await service.authorizeForSessionUser(
      sessionUser(),
      url,
      await desktopSubmissionRequest(),
    );
    const code = new URL(redirect.headers.get('location')!).searchParams.get('code')!;

    const request = formRequest('/v1/auth/user-access/session', {
      client_id: PROVON_DESKTOP_CLIENT_ID,
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'http://127.0.0.1:4123/callback',
      code_verifier: VERIFIER,
    });
    const response = await service.exchangeSession(request);

    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('__Secure-authjs.session-token=sealed');
    await expect(response.json()).resolves.toEqual({
      ok: true,
      user: { id: 'user_1', email: 'user@example.com', name: 'User' },
    });
    expect(consumeAuthorizationCode).toHaveBeenCalledWith(
      expect.objectContaining({
        codeHash: expect.any(String),
        clientId: PROVON_DESKTOP_CLIENT_ID,
        redirectUri: 'http://127.0.0.1:4123/callback',
        codeChallenge: await createPkceChallenge(VERIFIER),
      }),
    );
    expect(loadUser).toHaveBeenCalledWith('user_1');
    expect(sessionIssuer.issue).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      request,
    );
  });

  it('returns a session cookie when the exchange body is consumed under host trust', async () => {
    const store = userAccessTokenStore({
      consumeAuthorizationCode: vi.fn(async () => ({
        userId: 'user_1',
        defaultProjectId: null,
      })),
    });
    const service = new UserAccessTokenService({
      store,
      now: () => 1_700_000_000_000,
      desktopHandoff: {
        loadUser: vi.fn(async () => ({
          id: 'user_1',
          email: 'user@example.com',
          name: 'User',
          emailVerified: null,
          image: null,
        })),
        sessionIssuer: createDesktopSessionIssuer({
          secret: 'desktop-session-secret',
          env: {
            PROVON_AUTH_TRUST_HOST: 'true',
            PROVON_AUTH_COOKIE_DOMAIN: '.provon.dev',
            PROVON_AUTH_ORIGIN: 'https://api.provon.dev',
          },
          now: () => 1_700_000_000_000,
        }),
      },
    });

    const response = await service.exchangeSession(
      formRequest('/v1/auth/user-access/session', {
        client_id: PROVON_DESKTOP_CLIENT_ID,
        grant_type: 'authorization_code',
        code: 'uac_provon_code',
        redirect_uri: 'http://127.0.0.1:4123/callback',
        code_verifier: VERIFIER,
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('__Secure-authjs.session-token=');
  });

  it('rejects a replayed desktop authorization code', async () => {
    const consumeAuthorizationCode = vi
      .fn()
      .mockResolvedValueOnce({ userId: 'user_1', defaultProjectId: null })
      .mockResolvedValue(null);
    const store = userAccessTokenStore({ consumeAuthorizationCode });
    const service = new UserAccessTokenService({
      store,
      now: () => 1_000,
      desktopHandoff: {
        loadUser: vi.fn(async () => ({
          id: 'user_1',
          email: 'user@example.com',
          name: 'User',
          emailVerified: 1,
          image: null,
        })),
        sessionIssuer: { issue: vi.fn(async () => ({ setCookie: 'session=sealed' })) },
      },
    });
    const url = await desktopAuthorizationUrl();
    const redirect = await service.authorizeForSessionUser(
      sessionUser(),
      url,
      await desktopSubmissionRequest(),
    );
    const code = new URL(redirect.headers.get('location')!).searchParams.get('code')!;
    const exchange = () =>
      service.exchangeSession(
        formRequest('/v1/auth/user-access/session', {
          client_id: PROVON_DESKTOP_CLIENT_ID,
          grant_type: 'authorization_code',
          code,
          redirect_uri: 'http://127.0.0.1:4123/callback',
          code_verifier: VERIFIER,
        }),
      );

    expect((await exchange()).status).toBe(200);
    const replay = await exchange();
    expect(replay.status).toBe(400);
    await expect(replay.json()).resolves.toMatchObject({ error: 'invalid_grant' });
  });

  it('rejects a desktop authorization code with the wrong verifier or wrong client', async () => {
    const store = userAccessTokenStore();
    const service = new UserAccessTokenService({
      store,
      now: () => 1_000,
      desktopHandoff: {
        loadUser: vi.fn(async () => null),
        sessionIssuer: { issue: vi.fn(async () => ({ setCookie: '' })) },
      },
    });
    const url = await desktopAuthorizationUrl();
    const redirect = await service.authorizeForSessionUser(
      sessionUser(),
      url,
      await desktopSubmissionRequest(),
    );
    const code = new URL(redirect.headers.get('location')!).searchParams.get('code')!;

    const wrongVerifier = await service.exchangeSession(
      formRequest('/v1/auth/user-access/session', {
        client_id: PROVON_DESKTOP_CLIENT_ID,
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'http://127.0.0.1:4123/callback',
        code_verifier: 'wrong-verifier-wrong-verifier-wrong-verifier-wrong-1',
      }),
    );
    expect(wrongVerifier.status).toBe(400);
    expect(store.consumeAuthorizationCode).toHaveBeenCalledWith(
      expect.objectContaining({
        codeHash: expect.any(String),
        clientId: PROVON_DESKTOP_CLIENT_ID,
        redirectUri: 'http://127.0.0.1:4123/callback',
      }),
    );

    const tokenExchange = await service.exchangeToken(
      formRequest('/v1/auth/user-access/token', {
        client_id: PROVON_DESKTOP_CLIENT_ID,
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'http://127.0.0.1:4123/callback',
        code_verifier: VERIFIER,
      }),
    );
    expect(tokenExchange.status).toBe(400);
    await expect(tokenExchange.json()).resolves.toMatchObject({ error: 'invalid_client' });
  });
});

function userAccessTokenStore(overrides: Partial<OAuthGrantStore> = {}): OAuthGrantStore {
  return {
    createAuthorizationCode: vi.fn(async () => undefined),
    exchangeAuthorizationCode: vi.fn(async () => null),
    consumeAuthorizationCode: vi.fn(async () => null),
    rotateRefreshToken: vi.fn(async () => ({ status: 'invalid' as const })),
    resolveAccessToken: vi.fn(async () => null),
    recordGrantUsed: vi.fn(async () => undefined),
    revokeToken: vi.fn(async () => false),
    ...overrides,
  };
}

async function authorizationUrl(projectId?: string): Promise<URL> {
  const url = new URL('https://provon.test/v1/auth/user-access/authorize');
  url.searchParams.set('redirect_uri', 'http://127.0.0.1:4123/callback');
  url.searchParams.set('state', 'abcdefghijklmnop');
  url.searchParams.set('client_id', PROVON_CLI_CLIENT_ID);
  url.searchParams.set('code_challenge', await createPkceChallenge(VERIFIER));
  url.searchParams.set('code_challenge_method', 'S256');
  if (projectId) url.searchParams.set('project_id', projectId);
  return url;
}

async function desktopAuthorizationUrl(): Promise<URL> {
  const url = new URL('https://provon.test/v1/auth/user-access/authorize');
  url.searchParams.set('redirect_uri', 'http://127.0.0.1:4123/callback');
  url.searchParams.set('state', 'abcdefghijklmnop');
  url.searchParams.set('client_id', PROVON_DESKTOP_CLIENT_ID);
  url.searchParams.set('code_challenge', await createPkceChallenge(VERIFIER));
  url.searchParams.set('code_challenge_method', 'S256');
  return url;
}

async function desktopSubmissionRequest(): Promise<Request> {
  return new Request('https://provon.test/v1/auth/user-access/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      redirect_uri: 'http://127.0.0.1:4123/callback',
      state: 'abcdefghijklmnop',
      client_id: PROVON_DESKTOP_CLIENT_ID,
      code_challenge: await createPkceChallenge(VERIFIER),
      code_challenge_method: 'S256',
    }),
  });
}

function formRequest(path: string, values: Record<string, string>): Request {
  return new Request(`https://provon.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: PROVON_CLI_CLIENT_ID, ...values }),
  });
}

function sessionUser(): SessionUser {
  return {
    id: 'user_1',
    email: 'user@example.com',
    canCreateOrganizations: false,
    organizations: [
      {
        id: 'organization_1',
        slug: 'organization',
        name: 'Organization',
        kind: 'standard',
        role: 'OWNER',
        projects: [
          {
            id: 'project_owner',
            slug: 'owner-project',
            name: 'Owner project',
            role: 'OWNER',
            activatedAt: null,
          },
          {
            id: 'project_member',
            slug: 'member-project',
            name: 'Member project',
            role: 'MEMBER',
            activatedAt: null,
          },
        ],
      },
    ],
  };
}
