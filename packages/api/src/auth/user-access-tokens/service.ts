import {
  ACCESS_TOKEN_TTL_MS,
  AUTHORIZATION_CODE_TTL_MS,
  REFRESH_TOKEN_TTL_MS,
  PROVON_CLI_CLIENT_ID,
  PROVON_DESKTOP_CLIENT_ID,
  PROVON_AUTHORIZATION_CODE_PREFIX,
  PROVON_REFRESH_TOKEN_PREFIX,
  createPkceChallenge,
  isLoopbackRedirectUri,
  isValidPkceVerifier,
  mintAccessTokenSecret,
  createAccessGrantId,
  createAuthorizationCodeGrantId,
  mintAuthorizationCodeSecret,
  mintRefreshTokenSecret,
  type OAuthGrantStore,
} from '@provon/auth/oauth/grant-store';
import type { AuthIdentityUserRecord } from '@provon/auth/identity/store';
import {
  USER_AUTHORIZATION_PATH,
  USER_AUTHORIZATION_SWITCH_ACCOUNT_PATH,
} from '@provon/auth/paths';
import { sha256Base64Url } from '@provon/auth/crypto/material';
import { findProjectAccess, type SessionUser } from '@provon/tenancy/session-user';
import type { DesktopSessionIssuer } from '../desktop-session.js';

type NativeClientGrant = 'token' | 'session';

interface NativeClient {
  id: string;
  displayName: string;
  grant: NativeClientGrant;
  requiresDefaultProject: boolean;
}

const NATIVE_CLIENTS = new Map<string, NativeClient>([
  [
    PROVON_CLI_CLIENT_ID,
    {
      id: PROVON_CLI_CLIENT_ID,
      displayName: 'Provon CLI',
      grant: 'token',
      requiresDefaultProject: true,
    },
  ],
  [
    PROVON_DESKTOP_CLIENT_ID,
    {
      id: PROVON_DESKTOP_CLIENT_ID,
      displayName: 'Provon Desktop',
      grant: 'session',
      requiresDefaultProject: false,
    },
  ],
]);

export interface DesktopHandoffOptions {
  loadUser(userId: string): Promise<AuthIdentityUserRecord | null>;
  sessionIssuer: DesktopSessionIssuer;
}

export interface UserAccessTokenServiceOptions {
  store: OAuthGrantStore;
  now?: () => number;
  desktopHandoff?: DesktopHandoffOptions;
}

export class UserAccessTokenService {
  private readonly store: OAuthGrantStore;
  private readonly now: () => number;
  private readonly desktopHandoff: DesktopHandoffOptions | undefined;

  constructor(options: UserAccessTokenServiceOptions) {
    this.store = options.store;
    this.now = options.now ?? (() => Date.now());
    this.desktopHandoff = options.desktopHandoff;
  }

  async authorizeForSessionUser(user: SessionUser, url: URL, request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      const context = authorizationContext(url);
      if (context instanceof Response) return context;
      // Native clients that do not bind a project (the desktop app) are
      // first-party and already verified by the browser session; issuing the
      // code directly keeps sign-in to a single browser round trip.
      if (!context.client.requiresDefaultProject) {
        return this.issueAuthorizationCode(user, { ...context, defaultProjectId: '' });
      }
      return authorizationPrompt(user, context, `${url.pathname}${url.search}`);
    }

    const submission = await authorizationSubmission(request);
    if (submission instanceof Response) return submission;
    if (
      submission.client.requiresDefaultProject &&
      !findProjectAccess(user.organizations, submission.defaultProjectId)
    ) {
      return protocolError('invalid_request', 'Selected project is not available', 403);
    }

    return this.issueAuthorizationCode(user, submission);
  }

  private async issueAuthorizationCode(
    user: SessionUser,
    context: AuthorizationSubmission,
  ): Promise<Response> {
    const now = this.now();
    const code = mintAuthorizationCodeSecret();
    await this.store.createAuthorizationCode({
      id: createAuthorizationCodeGrantId(),
      codeHash: await sha256Base64Url(code),
      userId: user.id,
      clientId: context.clientId,
      redirectUri: context.redirectUri,
      codeChallenge: context.codeChallenge,
      defaultProjectId: context.client.requiresDefaultProject ? context.defaultProjectId : null,
      expiresAt: now + AUTHORIZATION_CODE_TTL_MS,
      now,
    });

    return redirectToCallback(context, code);
  }

  async exchangeToken(request: Request): Promise<Response> {
    const form = await readForm(request);
    if (!form) return protocolError('invalid_request', 'Token request is invalid');

    const clientId = formString(form, 'client_id');
    const client = NATIVE_CLIENTS.get(clientId);
    if (!client || client.grant !== 'token') {
      return protocolError('invalid_client', 'Client is not registered for token exchange');
    }
    const grantType = formString(form, 'grant_type');
    if (grantType === 'authorization_code') {
      return this.exchangeAuthorizationCode(form, clientId);
    }
    if (grantType === 'refresh_token') return this.exchangeRefreshToken(form, clientId);
    return protocolError('unsupported_grant_type', 'Unsupported grant type');
  }

  async exchangeSession(request: Request): Promise<Response> {
    if (!this.desktopHandoff) {
      return protocolError('invalid_request', 'Desktop authorization is not configured', 503);
    }
    const form = await readForm(request);
    if (!form) return protocolError('invalid_request', 'Session request is invalid');
    const clientId = formString(form, 'client_id');
    const client = NATIVE_CLIENTS.get(clientId);
    if (!client || client.grant !== 'session') {
      return protocolError('invalid_client', 'Client is not registered for session exchange');
    }
    if (formString(form, 'grant_type') !== 'authorization_code') {
      return protocolError('unsupported_grant_type', 'Unsupported grant type');
    }
    const code = formString(form, 'code');
    const redirectUri = formString(form, 'redirect_uri');
    const verifier = formString(form, 'code_verifier');
    if (
      !code.startsWith(PROVON_AUTHORIZATION_CODE_PREFIX) ||
      !isLoopbackRedirectUri(redirectUri) ||
      !isValidPkceVerifier(verifier)
    ) {
      return protocolError('invalid_grant', 'Authorization code is invalid or expired');
    }

    const consumed = await this.store.consumeAuthorizationCode({
      codeHash: await sha256Base64Url(code),
      clientId,
      redirectUri,
      codeChallenge: await createPkceChallenge(verifier),
      now: this.now(),
    });
    if (!consumed) {
      return protocolError('invalid_grant', 'Authorization code is invalid or expired');
    }
    const user = await this.desktopHandoff.loadUser(consumed.userId);
    if (!user) return protocolError('invalid_grant', 'Authorization code is invalid or expired');
    const { setCookie } = await this.desktopHandoff.sessionIssuer.issue(user, request);
    return Response.json(
      { ok: true, user: { id: user.id, email: user.email, name: user.name } },
      {
        headers: {
          'cache-control': 'no-store',
          pragma: 'no-cache',
          'set-cookie': setCookie,
        },
      },
    );
  }

  async revokeToken(request: Request): Promise<Response> {
    const form = await readForm(request);
    if (!form) return protocolError('invalid_request', 'Revocation request is invalid');
    const clientId = formString(form, 'client_id');
    const client = NATIVE_CLIENTS.get(clientId);
    if (!client || client.grant !== 'token') {
      return protocolError('invalid_client', 'Client is not registered');
    }
    const token = formString(form, 'token');
    if (token) {
      await this.store.revokeToken({
        tokenHash: await sha256Base64Url(token),
        clientId,
        now: this.now(),
      });
    }
    return new Response(null, {
      status: 200,
      headers: { 'cache-control': 'no-store' },
    });
  }

  private async exchangeAuthorizationCode(form: FormData, clientId: string): Promise<Response> {
    const code = formString(form, 'code');
    const redirectUri = formString(form, 'redirect_uri');
    const verifier = formString(form, 'code_verifier');
    if (
      !code.startsWith(PROVON_AUTHORIZATION_CODE_PREFIX) ||
      !isLoopbackRedirectUri(redirectUri) ||
      !isValidPkceVerifier(verifier)
    ) {
      return protocolError('invalid_grant', 'Authorization code is invalid or expired');
    }

    const now = this.now();
    const accessToken = mintAccessTokenSecret();
    const refreshToken = mintRefreshTokenSecret();
    const exchanged = await this.store.exchangeAuthorizationCode({
      id: createAccessGrantId(),
      codeHash: await sha256Base64Url(code),
      clientId,
      redirectUri,
      codeChallenge: await createPkceChallenge(verifier),
      accessTokenHash: await sha256Base64Url(accessToken),
      accessTokenIssuedAt: now,
      accessTokenExpiresAt: now + ACCESS_TOKEN_TTL_MS,
      refreshTokenHash: await sha256Base64Url(refreshToken),
      refreshTokenExpiresAt: now + REFRESH_TOKEN_TTL_MS,
      now,
    });
    if (!exchanged) {
      return protocolError('invalid_grant', 'Authorization code is invalid or expired');
    }

    return tokenResponse({
      accessToken,
      accessTokenExpiresAt: now + ACCESS_TOKEN_TTL_MS,
      refreshToken,
      refreshTokenExpiresAt: now + REFRESH_TOKEN_TTL_MS,
      defaultProjectId: exchanged.defaultProjectId ?? undefined,
      now,
    });
  }

  private async exchangeRefreshToken(form: FormData, clientId: string): Promise<Response> {
    const currentRefreshToken = formString(form, 'refresh_token');
    if (!currentRefreshToken.startsWith(PROVON_REFRESH_TOKEN_PREFIX)) {
      return protocolError('invalid_grant', 'Refresh token is invalid or expired');
    }

    const now = this.now();
    const accessToken = mintAccessTokenSecret();
    const refreshToken = mintRefreshTokenSecret();
    const rotation = await this.store.rotateRefreshToken({
      refreshTokenHash: await sha256Base64Url(currentRefreshToken),
      clientId,
      accessTokenHash: await sha256Base64Url(accessToken),
      accessTokenIssuedAt: now,
      accessTokenExpiresAt: now + ACCESS_TOKEN_TTL_MS,
      nextRefreshTokenHash: await sha256Base64Url(refreshToken),
      now,
    });
    if (rotation.status !== 'rotated') {
      return protocolError('invalid_grant', 'Refresh token is invalid or expired');
    }

    return tokenResponse({
      accessToken,
      accessTokenExpiresAt: now + ACCESS_TOKEN_TTL_MS,
      refreshToken,
      refreshTokenExpiresAt: rotation.refreshTokenExpiresAt,
      now,
    });
  }
}

interface AuthorizationContext {
  redirectUri: string;
  state: string;
  client: NativeClient;
  clientId: string;
  clientDisplayName: string;
  codeChallenge: string;
  projectHint: string | null;
}

interface AuthorizationSubmission extends AuthorizationContext {
  defaultProjectId: string;
}

function authorizationContext(url: URL): AuthorizationContext | Response {
  const redirectUri = url.searchParams.get('redirect_uri')?.trim() ?? '';
  const state = url.searchParams.get('state')?.trim() ?? '';
  const clientId = url.searchParams.get('client_id')?.trim() ?? '';
  const client = NATIVE_CLIENTS.get(clientId);
  if (!client) return protocolError('invalid_client', 'Client is not registered');
  const codeChallenge = url.searchParams.get('code_challenge')?.trim() ?? '';
  const codeChallengeMethod = url.searchParams.get('code_challenge_method')?.trim() ?? '';
  if (!isLoopbackRedirectUri(redirectUri)) {
    return protocolError('invalid_request', 'Redirect URI must be a loopback HTTP URL');
  }
  if (!/^[A-Za-z0-9._~-]{16,256}$/.test(state)) {
    return protocolError('invalid_request', 'Authorization state is invalid');
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) || codeChallengeMethod !== 'S256') {
    return protocolError('invalid_request', 'PKCE S256 challenge is required');
  }
  return {
    redirectUri,
    state,
    client,
    clientId: client.id,
    clientDisplayName: client.displayName,
    codeChallenge,
    projectHint: url.searchParams.get('project_id')?.trim() || null,
  };
}

async function authorizationSubmission(
  request: Request,
): Promise<AuthorizationSubmission | Response> {
  const form = await readForm(request);
  if (!form) return protocolError('invalid_request', 'Authorization form is invalid');
  const url = new URL(request.url);
  for (const name of [
    'redirect_uri',
    'state',
    'client_id',
    'code_challenge',
    'code_challenge_method',
    'project_id',
  ]) {
    const value = formString(form, name);
    if (value) url.searchParams.set(name, value);
  }
  const context = authorizationContext(url);
  if (context instanceof Response) return context;
  const defaultProjectId = context.client.requiresDefaultProject
    ? formString(form, 'default_project_id')
    : '';
  if (context.client.requiresDefaultProject && !defaultProjectId) {
    return protocolError('invalid_request', 'A default project is required');
  }
  return { ...context, defaultProjectId };
}

function redirectToCallback(
  submission: { redirectUri: string; state: string },
  code: string,
): Response {
  const callback = new URL(submission.redirectUri);
  callback.searchParams.set('code', code);
  callback.searchParams.set('state', submission.state);
  return new Response(null, {
    status: 303,
    headers: {
      location: callback.toString(),
      'cache-control': 'no-store',
    },
  });
}

function authorizationPrompt(
  user: SessionUser,
  input: AuthorizationContext,
  returnTo: string,
): Response {
  const projectOptions = projectOptionsFor(user, input.projectHint);
  const form = projectOptions
    ? `<form method="post" action="${USER_AUTHORIZATION_PATH}">
        <label for="defaultProjectId">Default project</label>
        <select id="defaultProjectId" name="default_project_id" required>
          ${projectOptions}
        </select>
        ${hiddenInput('redirect_uri', input.redirectUri)}
        ${hiddenInput('state', input.state)}
        ${hiddenInput('client_id', input.clientId)}
        ${hiddenInput('code_challenge', input.codeChallenge)}
        ${hiddenInput('code_challenge_method', 'S256')}
        <button type="submit" class="primary">Authorize ${escapeHtml(input.client.displayName)}</button>
      </form>`
    : '<p>No projects are available for authorization.</p>';
  const description =
    'This client will act as your user and follow your current project roles. Choose its initial project context.';
  const accountName = user.name?.trim() ? ` (${escapeHtml(user.name.trim())})` : '';

  return htmlResponse(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="light dark" />
    <title>Authorize ${escapeHtml(input.clientDisplayName)}</title>
    <style>
      :root { color-scheme: light dark; --bg: #f9f9f9; --card: #ffffff; --fg: #0d0d0d; --muted: #5d5d5d; --border: rgb(0 0 0 / 10%); --primary: #0d0d0d; --primary-fg: #ffffff; }
      @media (prefers-color-scheme: dark) { :root { --bg: #0d0d0d; --card: #171717; --fg: #f3f3f3; --muted: #a3a3a3; --border: rgb(255 255 255 / 12%); --primary: #f3f3f3; --primary-fg: #0d0d0d; } }
      * { box-sizing: border-box; }
      body { margin: 0; padding: 48px 24px; background: var(--bg); color: var(--fg); font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif; line-height: 1.5; }
      main { max-width: 32rem; margin: 0 auto; padding: 32px; border: 1px solid var(--border); border-radius: 20px; background: var(--card); }
      h1 { margin: 0 0 12px; font-size: 1.5rem; font-weight: 500; letter-spacing: -0.02em; }
      p { margin: 0 0 16px; color: var(--muted); }
      p.account { color: var(--fg); }
      label { display: block; margin-bottom: 6px; font-weight: 500; }
      select { display: block; width: 100%; margin-bottom: 16px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--card); color: var(--fg); font: inherit; }
      button { font: inherit; cursor: pointer; }
      button.primary { width: 100%; height: 44px; border: 0; border-radius: 9999px; background: var(--primary); color: var(--primary-fg); font-weight: 500; }
      .switch-account { margin-top: 20px; text-align: center; }
      button.link { border: 0; padding: 0; background: transparent; color: var(--muted); font-size: 0.875rem; text-decoration: underline; text-underline-offset: 3px; }
      button.link:hover { color: var(--fg); }
      button:focus-visible { outline: 2px solid #0169cc; outline-offset: 2px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Authorize ${escapeHtml(input.clientDisplayName)}</h1>
      <p class="account">Signed in as <strong>${escapeHtml(user.email)}</strong>${accountName}.</p>
      <p>${description}</p>
      ${form}
      <form method="post" action="${USER_AUTHORIZATION_SWITCH_ACCOUNT_PATH}" class="switch-account">
        ${hiddenInput('return_to', returnTo)}
        <button type="submit" class="link">Not you? Use a different account</button>
      </form>
    </main>
  </body>
</html>`);
}

function projectOptionsFor(user: SessionUser, projectHint: string | null): string {
  return user.organizations
    .map((organization) => {
      const options = organization.projects
        .map((project) => {
          const selected = project.id === projectHint ? ' selected' : '';
          return `<option value="${escapeHtml(project.id)}"${selected}>${escapeHtml(project.name)}</option>`;
        })
        .join('');
      return options
        ? `<optgroup label="${escapeHtml(organization.name)}">${options}</optgroup>`
        : '';
    })
    .join('');
}

function tokenResponse(input: {
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
  defaultProjectId?: string;
  now: number;
}): Response {
  return jsonNoStore({
    token_type: 'Bearer',
    access_token: input.accessToken,
    expires_in: secondsUntil(input.accessTokenExpiresAt, input.now),
    refresh_token: input.refreshToken,
    refresh_token_expires_in: secondsUntil(input.refreshTokenExpiresAt, input.now),
    ...(input.defaultProjectId ? { default_project_id: input.defaultProjectId } : {}),
  });
}

function protocolError(error: string, description: string, status = 400): Response {
  return jsonNoStore({ error, error_description: description }, status);
}

function jsonNoStore(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      pragma: 'no-cache',
    },
  });
}

async function readForm(request: Request): Promise<FormData | null> {
  return request.formData().catch(() => null);
}

function formString(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function secondsUntil(expiresAt: number, now: number): number {
  return Math.max(0, Math.floor((expiresAt - now) / 1000));
}

function hiddenInput(name: string, value: string): string {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}" />`;
}

function htmlResponse(body: string): Response {
  return new Response(body, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
