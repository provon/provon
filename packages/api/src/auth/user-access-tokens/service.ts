import {
  ACCESS_TOKEN_TTL_MS,
  AUTHORIZATION_CODE_TTL_MS,
  REFRESH_TOKEN_TTL_MS,
  PROVON_CLI_CLIENT_ID,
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
import { USER_AUTHORIZATION_PATH } from '@provon/auth/paths';
import { sha256Base64Url } from '@provon/auth/crypto/material';
import { findProjectAccess, type SessionUser } from '@provon/tenancy/session-user';

const USER_ACCESS_CLIENTS = new Map([
  [PROVON_CLI_CLIENT_ID, { id: PROVON_CLI_CLIENT_ID, displayName: 'Provon CLI' }],
]);

export interface UserAccessTokenServiceOptions {
  store: OAuthGrantStore;
  now?: () => number;
}

export class UserAccessTokenService {
  private readonly store: OAuthGrantStore;
  private readonly now: () => number;

  constructor(options: UserAccessTokenServiceOptions) {
    this.store = options.store;
    this.now = options.now ?? (() => Date.now());
  }

  async authorizeForSessionUser(user: SessionUser, url: URL, request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      const context = authorizationContext(url);
      if (context instanceof Response) return context;
      return authorizationPrompt(user, context);
    }

    const submission = await authorizationSubmission(request);
    if (submission instanceof Response) return submission;
    if (!findProjectAccess(user.organizations, submission.defaultProjectId)) {
      return protocolError('invalid_request', 'Selected project is not available', 403);
    }

    const now = this.now();
    const code = mintAuthorizationCodeSecret();
    await this.store.createAuthorizationCode({
      id: createAuthorizationCodeGrantId(),
      codeHash: await sha256Base64Url(code),
      userId: user.id,
      clientId: submission.clientId,
      redirectUri: submission.redirectUri,
      codeChallenge: submission.codeChallenge,
      defaultProjectId: submission.defaultProjectId,
      expiresAt: now + AUTHORIZATION_CODE_TTL_MS,
      now,
    });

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

  async exchangeToken(request: Request): Promise<Response> {
    const form = await readForm(request);
    if (!form) return protocolError('invalid_request', 'Token request is invalid');

    const clientId = formString(form, 'client_id');
    if (!USER_ACCESS_CLIENTS.has(clientId)) {
      return protocolError('invalid_client', 'Client is not registered');
    }
    const grantType = formString(form, 'grant_type');
    if (grantType === 'authorization_code') {
      return this.exchangeAuthorizationCode(form, clientId);
    }
    if (grantType === 'refresh_token') return this.exchangeRefreshToken(form, clientId);
    return protocolError('unsupported_grant_type', 'Unsupported grant type');
  }

  async revokeToken(request: Request): Promise<Response> {
    const form = await readForm(request);
    if (!form) return protocolError('invalid_request', 'Revocation request is invalid');
    const clientId = formString(form, 'client_id');
    if (!USER_ACCESS_CLIENTS.has(clientId)) {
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
      defaultProjectId: exchanged.defaultProjectId,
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
  const client = USER_ACCESS_CLIENTS.get(clientId);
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
  const defaultProjectId = formString(form, 'default_project_id');
  if (!defaultProjectId) return protocolError('invalid_request', 'A default project is required');
  return { ...context, defaultProjectId };
}

function authorizationPrompt(user: SessionUser, input: AuthorizationContext): Response {
  const projectOptions = user.organizations
    .map((organization) => {
      const options = organization.projects
        .map((project) => {
          const selected = project.id === input.projectHint ? ' selected' : '';
          return `<option value="${escapeHtml(project.id)}"${selected}>${escapeHtml(project.name)}</option>`;
        })
        .join('');
      return options
        ? `<optgroup label="${escapeHtml(organization.name)}">${options}</optgroup>`
        : '';
    })
    .join('');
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
        <button type="submit">Authorize client</button>
      </form>`
    : '<p>No projects are available for authorization.</p>';

  return htmlResponse(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Authorize ${escapeHtml(input.clientDisplayName)}</title>
    <style>
      body { font-family: system-ui, sans-serif; margin: 2rem; color: #111827; }
      main { max-width: 36rem; margin: 0 auto; }
      button { border: 0; border-radius: 0.375rem; padding: 0.625rem 0.875rem; background: #111827; color: white; font-weight: 600; cursor: pointer; }
      p { color: #4b5563; line-height: 1.5; }
      label { display: block; margin-bottom: 0.375rem; font-weight: 600; }
      select { display: block; width: 100%; margin-bottom: 1rem; padding: 0.625rem; }
    </style>
  </head>
  <body>
    <main>
      <h1>Authorize ${escapeHtml(input.clientDisplayName)}</h1>
      <p>This client will act as your user and follow your current project roles. Choose its initial project context.</p>
      ${form}
    </main>
  </body>
</html>`);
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
