import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import {
  PROVON_CLI_CLIENT_ID,
  PROVON_AUTHORIZATION_CODE_PREFIX,
  PROVON_ACCESS_TOKEN_PREFIX,
  PROVON_REFRESH_TOKEN_PREFIX,
} from '@provon/auth/oauth/grant-store';
import {
  USER_AUTHORIZATION_PATH,
  USER_ACCESS_TOKEN_PATH,
  USER_ACCESS_REVOCATION_PATH,
} from '@provon/auth/paths';
import { Command, InvalidArgumentError } from 'commander';
import { optionalString } from '../parsing.js';
import {
  DEFAULT_API_URL,
  listAuthProfiles,
  maskApiKey,
  readAuthProfile,
  removeAuthProfile,
  setActiveProfile,
  updateAuthProfile,
  type UserAccessCredential,
} from '../auth-store.js';
import { type CliRuntime, type GlobalOptions } from '../cli-runtime.js';
import { configureCommandIo, runCommandAction } from '../command-action.js';
import { CliCommandInputError, errorMessage } from '../cli-errors.js';
import { writeSuccess } from '../output.js';

interface AuthCommandOptions {
  apiKey?: string;
  project?: string;
  profile?: string;
  open?: boolean;
  timeoutMs?: number;
}

export function registerAuthCommands(program: Command, runtime: CliRuntime): void {
  const auth = new Command('auth').description('Manage local Provon CLI authentication profiles.');
  configureCommandIo(auth, runtime);

  const login = auth
    .command('login')
    .description('Start browser-based user authorization for the CLI.')
    .option('--profile <name>', 'profile name')
    .option(
      '--timeout-ms <ms>',
      'maximum time to wait for browser authorization',
      parsePositiveInteger,
      120_000,
    )
    .option('--no-open', 'print the authorization URL instead of opening a browser');
  login.action((options: AuthCommandOptions) =>
    runCommandAction(runtime, async () => {
      const global = login.optsWithGlobals<GlobalOptions>();
      const existing = await readAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profile: options.profile ?? global.profile,
      });
      const name = existing.profileName;
      const apiUrl =
        optionalString(runtime.env['PROVON_API_URL']) ??
        existing.profile?.apiUrl ??
        DEFAULT_API_URL;

      const callback = await createCliAuthCallback({
        state: randomBytes(32).toString('base64url'),
        timeoutMs: options.timeoutMs ?? 120_000,
      });
      const codeVerifier = randomBytes(32).toString('base64url');
      const authorizationUrl = userDelegatedAccessUrl({
        apiUrl,
        redirectUri: callback.redirectUri,
        state: callback.state,
        codeChallenge: pkceChallenge(codeVerifier),
        projectId: optionalString(global.project),
      });
      try {
        if (options.open !== false) {
          await runtime.openUrl(authorizationUrl).catch(() => {
            runtime.stderr(`Open this URL to authorize Provon CLI:\n${authorizationUrl}\n`);
          });
        } else {
          runtime.stderr(`Open this URL to authorize Provon CLI:\n${authorizationUrl}\n`);
        }

        const result = await callback.result;
        const tokens = await exchangeAuthorizationCode(runtime, {
          apiUrl,
          redirectUri: callback.redirectUri,
          code: result.code,
          codeVerifier,
        });
        const organizationId = await resolveDefaultOrganizationId(
          runtime,
          apiUrl,
          tokens.credential.accessToken,
          tokens.defaultProjectId,
        );
        const saved = await updateAuthProfile({
          store: runtime.authStore,
          env: runtime.env,
          profileName: name,
          update: {
            apiUrl,
            credential: tokens.credential,
            projectId: tokens.defaultProjectId,
            ...(organizationId ? { organizationId } : {}),
          },
        });
        writeSuccess(runtime, {
          profile: name,
          configPath: saved.configPath,
          apiUrl,
          projectId: tokens.defaultProjectId,
          organizationId: saved.profile.organizationId ?? null,
          credentialType: 'user_access',
          accessToken: maskApiKey(tokens.credential.accessToken),
          accessTokenExpiresAt: tokens.credential.accessTokenExpiresAt,
        });
      } finally {
        await callback.close();
      }
    }),
  );

  const token = new Command('token').description('Manage local API-key credentials.');
  configureCommandIo(token, runtime);

  const tokenSet = token
    .command('set')
    .description('Store an API key and default API origin for later CLI commands.')
    .option('--api-key <key>', 'Provon project API key')
    .option('--project <id>', 'default project id for workspace-scoped routes')
    .option('--profile <name>', 'profile name');
  tokenSet.action((options: AuthCommandOptions) =>
    runCommandAction(runtime, async () => {
      const global = tokenSet.optsWithGlobals<GlobalOptions>();
      const existing = await readAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profile: options.profile ?? global.profile,
      });
      const name = existing.profileName;
      const apiKey =
        optionalString(options.apiKey) ??
        optionalString(global.apiKey) ??
        optionalString(runtime.env['PROVON_API_KEY']);
      if (!apiKey) {
        throw new CliCommandInputError(
          'auth.missing_api_key',
          'Missing API key. Pass --api-key or set PROVON_API_KEY.',
          { exitCode: 3 },
        );
      }
      const apiUrl =
        optionalString(runtime.env['PROVON_API_URL']) ??
        existing.profile?.apiUrl ??
        DEFAULT_API_URL;
      const projectId =
        optionalString(options.project) ??
        optionalString(global.project) ??
        optionalString(runtime.env['PROVON_PROJECT_ID']);
      const organizationId =
        optionalString(global.org) ?? optionalString(runtime.env['PROVON_ORG_ID']);
      const saved = await updateAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profileName: name,
        update: {
          apiUrl,
          credential: { type: 'project_api_key', apiKey },
          ...(projectId ? { projectId } : {}),
          ...(organizationId ? { organizationId } : {}),
        },
      });

      writeSuccess(runtime, {
        profile: name,
        configPath: saved.configPath,
        apiUrl: saved.profile.apiUrl,
        projectId: saved.profile.projectId ?? null,
        organizationId: saved.profile.organizationId ?? null,
        credentialType: 'project_api_key',
        apiKey: maskApiKey(apiKey),
      });
    }),
  );
  auth.addCommand(token);

  const status = auth.command('status').description('Show the active CLI authentication profile.');
  status.option('--profile <name>', 'profile name');
  status.action((options: AuthCommandOptions) =>
    runCommandAction(runtime, async () => {
      const global = status.optsWithGlobals<GlobalOptions>();
      const authProfile = await readAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profile: options.profile ?? global.profile,
      });
      const name = authProfile.profileName;
      const apiKeyOverride =
        optionalString(global.apiKey) ?? optionalString(runtime.env['PROVON_API_KEY']);
      const credential = apiKeyOverride
        ? ({ type: 'project_api_key', apiKey: apiKeyOverride } as const)
        : authProfile.profile?.credential;
      const authenticated =
        credential?.type === 'project_api_key' ||
        (credential?.type === 'user_access' && credential.refreshTokenExpiresAt > Date.now());
      const apiUrl =
        optionalString(runtime.env['PROVON_API_URL']) ??
        authProfile.profile?.apiUrl ??
        DEFAULT_API_URL;
      const projectId =
        optionalString(global.project) ??
        optionalString(runtime.env['PROVON_PROJECT_ID']) ??
        authProfile.profile?.projectId ??
        null;

      writeSuccess(runtime, {
        profile: name,
        authenticated,
        configured: Boolean(authProfile.profile),
        configPath: runtime.authStore.configPath(runtime.env),
        apiUrl,
        projectId,
        credentialType: credential?.type ?? null,
        apiKey: credential?.type === 'project_api_key' ? maskApiKey(credential.apiKey) : null,
        accessToken: credential?.type === 'user_access' ? maskApiKey(credential.accessToken) : null,
        accessTokenExpiresAt:
          credential?.type === 'user_access' ? credential.accessTokenExpiresAt : null,
        sessionExpiresAt:
          credential?.type === 'user_access' ? credential.refreshTokenExpiresAt : null,
        source: {
          credential: sourceFor(
            global.apiKey,
            runtime.env['PROVON_API_KEY'],
            authProfile.profile?.credential,
          ),
          apiUrl: sourceFor(undefined, runtime.env['PROVON_API_URL'], authProfile.profile?.apiUrl),
          projectId: sourceFor(
            global.project,
            runtime.env['PROVON_PROJECT_ID'],
            authProfile.profile?.projectId,
          ),
        },
      });
    }),
  );

  const logout = auth.command('logout').description('Remove a local CLI authentication profile.');
  logout.option('--profile <name>', 'profile name');
  logout.action((options: AuthCommandOptions) =>
    runCommandAction(runtime, async () => {
      const global = logout.optsWithGlobals<GlobalOptions>();
      const existing = await readAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profile: options.profile ?? global.profile,
      });
      const name = existing.profileName;
      const remoteRevoked =
        existing.profile?.credential?.type === 'user_access'
          ? await revokeUserAccessCredential(
              runtime,
              existing.profile.apiUrl,
              existing.profile.credential,
            )
          : null;
      const result = await removeAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profileName: name,
      });
      writeSuccess(runtime, {
        profile: name,
        removed: result.removed,
        remoteRevoked,
        configPath: result.configPath,
      });
    }),
  );

  const profiles = auth.command('profiles').description('List local authentication profiles.');
  profiles.action(() =>
    runCommandAction(runtime, async () => {
      const result = await listAuthProfiles({
        store: runtime.authStore,
        env: runtime.env,
      });
      writeSuccess(runtime, {
        configPath: runtime.authStore.configPath(runtime.env),
        ...result,
      });
    }),
  );

  const useProfile = auth
    .command('use')
    .description('Set the active local authentication profile.')
    .argument('<name>', 'profile name');
  useProfile.action((name: string) =>
    runCommandAction(runtime, async () => {
      const result = await setActiveProfile({
        store: runtime.authStore,
        env: runtime.env,
        profileName: name,
      });
      if (!result) {
        throw new CliCommandInputError(
          'auth.unknown_profile',
          `Profile "${name}" does not exist. Create it with "provon auth token set --profile ${name} ...".`,
        );
      }
      writeSuccess(runtime, {
        profile: name,
        activeProfile: name,
        configPath: result.configPath,
        apiUrl: result.profile.apiUrl,
        projectId: result.profile.projectId ?? null,
      });
    }),
  );

  program.addCommand(auth);
}

interface CliAuthCallbackResult {
  state: string;
  code: string;
}

async function createCliAuthCallback(input: { state: string; timeoutMs: number }): Promise<{
  state: string;
  redirectUri: string;
  result: Promise<CliAuthCallbackResult>;
  close: () => Promise<void>;
}> {
  let settled = false;
  let resolveResult!: (value: CliAuthCallbackResult) => void;
  let rejectResult!: (error: Error) => void;
  const result = new Promise<CliAuthCallbackResult>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  const timeout = setTimeout(() => {
    if (settled) return;
    settled = true;
    rejectResult(
      new CliCommandInputError(
        'auth.login_timeout',
        'Timed out waiting for browser authorization.',
        { exitCode: 8 },
      ),
    );
  }, input.timeoutMs);

  const server = createServer((request, response) => {
    void handleCliAuthCallbackRequest({
      request,
      response,
      expectedState: input.state,
      complete(value) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolveResult(value);
      },
      fail(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        rejectResult(error);
      },
    }).catch((error: unknown) => {
      if (!response.headersSent) {
        response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      }
      response.end('Provon CLI authorization failed.');
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      rejectResult(error instanceof Error ? error : new Error(String(error)));
    });
  });

  await new Promise<void>((resolve, reject) => {
    const rejectWithServerError = (error: Error) => {
      clearTimeout(timeout);
      reject(error);
    };
    server.once('error', rejectWithServerError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectWithServerError);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new CliCommandInputError('auth.callback_failed', 'Failed to start CLI callback server.', {
      exitCode: 1,
    });
  }

  return {
    state: input.state,
    redirectUri: `http://127.0.0.1:${address.port}/callback`,
    result,
    close: () =>
      new Promise((resolve) => {
        clearTimeout(timeout);
        server.close(() => resolve());
      }),
  };
}

async function handleCliAuthCallbackRequest(input: {
  request: IncomingMessage;
  response: ServerResponse;
  expectedState: string;
  complete: (value: CliAuthCallbackResult) => void;
  fail: (error: Error) => void;
}): Promise<void> {
  const url = new URL(input.request.url ?? '/', 'http://127.0.0.1');
  if (input.request.method !== 'GET' || url.pathname !== '/callback') {
    input.response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    input.response.end('Not found');
    return;
  }

  const state = url.searchParams.get('state') ?? '';
  const code = url.searchParams.get('code') ?? '';
  if (state !== input.expectedState || !code.startsWith(PROVON_AUTHORIZATION_CODE_PREFIX)) {
    input.response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    input.response.end('Invalid Provon CLI authorization callback.');
    input.fail(
      new CliCommandInputError('auth.invalid_callback', 'Invalid browser authorization callback.', {
        exitCode: 6,
      }),
    );
    return;
  }

  input.response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  input.response.end(
    '<!doctype html><title>Provon CLI authorized</title><p>Provon CLI is authorized. You can close this tab.</p>',
  );
  input.complete({ state, code });
}

function userDelegatedAccessUrl(input: {
  apiUrl: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  projectId?: string;
}): string {
  const url = new URL(USER_AUTHORIZATION_PATH, stripTrailingSlash(input.apiUrl));
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('state', input.state);
  url.searchParams.set('client_id', PROVON_CLI_CLIENT_ID);
  url.searchParams.set('code_challenge', input.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (input.projectId) url.searchParams.set('project_id', input.projectId);
  return url.toString();
}

async function exchangeAuthorizationCode(
  runtime: CliRuntime,
  input: {
    apiUrl: string;
    redirectUri: string;
    code: string;
    codeVerifier: string;
  },
): Promise<{ credential: UserAccessCredential; defaultProjectId: string }> {
  let response: Response;
  try {
    response = await runtime.fetchImpl(
      new URL(USER_ACCESS_TOKEN_PATH, stripTrailingSlash(input.apiUrl)),
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: PROVON_CLI_CLIENT_ID,
          code: input.code,
          redirect_uri: input.redirectUri,
          code_verifier: input.codeVerifier,
        }),
      },
    );
  } catch (error) {
    throw new CliCommandInputError(
      'auth.token_exchange_failed',
      `Failed to exchange CLI authorization code: ${errorMessage(error)}`,
      { exitCode: 7 },
    );
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new CliCommandInputError(
      'auth.token_exchange_failed',
      oauthErrorDescription(body) ?? 'CLI authorization code was rejected.',
      { exitCode: response.status >= 500 ? 7 : 6 },
    );
  }
  const token = parseTokenResponse(body);
  if (!token.defaultProjectId) {
    throw new CliCommandInputError(
      'auth.invalid_token_response',
      'CLI token response is missing a default project.',
      { exitCode: 6 },
    );
  }
  return {
    credential: token.credential,
    defaultProjectId: token.defaultProjectId,
  };
}

async function resolveDefaultOrganizationId(
  runtime: CliRuntime,
  apiUrl: string,
  accessToken: string,
  defaultProjectId: string,
): Promise<string | undefined> {
  try {
    const response = await runtime.fetchImpl(
      new URL('/v1/projects', `${apiUrl.replace(/\/+$/, '')}/`),
      {
        method: 'GET',
        headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
      },
    );
    if (!response.ok) return undefined;
    const body = await response.json().catch(() => null);
    if (!Array.isArray(body)) return undefined;
    const match = body.find((entry): entry is { id?: unknown; organizationId?: unknown } =>
      Boolean(
        entry && typeof entry === 'object' && (entry as { id?: unknown }).id === defaultProjectId,
      ),
    );
    return typeof match?.organizationId === 'string' && match.organizationId
      ? match.organizationId
      : undefined;
  } catch {
    return undefined;
  }
}

async function revokeUserAccessCredential(
  runtime: CliRuntime,
  apiUrl: string,
  credential: UserAccessCredential,
): Promise<boolean> {
  try {
    const response = await runtime.fetchImpl(
      new URL(USER_ACCESS_REVOCATION_PATH, stripTrailingSlash(apiUrl)),
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          token: credential.refreshToken,
          token_type_hint: 'refresh_token',
          client_id: PROVON_CLI_CLIENT_ID,
        }),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

function parseTokenResponse(body: unknown): {
  credential: UserAccessCredential;
  defaultProjectId?: string;
} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw invalidTokenResponse();
  }
  const record = body as Record<string, unknown>;
  const accessToken = optionalString(record['access_token']);
  const refreshToken = optionalString(record['refresh_token']);
  const expiresIn = positiveNumber(record['expires_in']);
  const refreshExpiresIn = positiveNumber(record['refresh_token_expires_in']);
  if (
    !accessToken?.startsWith(PROVON_ACCESS_TOKEN_PREFIX) ||
    !refreshToken?.startsWith(PROVON_REFRESH_TOKEN_PREFIX) ||
    !expiresIn ||
    !refreshExpiresIn
  ) {
    throw invalidTokenResponse();
  }
  const now = Date.now();
  return {
    credential: {
      type: 'user_access',
      accessToken,
      accessTokenExpiresAt: now + expiresIn * 1000,
      refreshToken,
      refreshTokenExpiresAt: now + refreshExpiresIn * 1000,
    },
    ...(optionalString(record['default_project_id'])
      ? { defaultProjectId: optionalString(record['default_project_id']) }
      : {}),
  };
}

function invalidTokenResponse(): CliCommandInputError {
  return new CliCommandInputError(
    'auth.invalid_token_response',
    'Provon returned an invalid CLI token response.',
    { exitCode: 6 },
  );
}

function oauthErrorDescription(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  return optionalString((body as Record<string, unknown>)['error_description']);
}

function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function parsePositiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError('expected a positive integer');
  }
  return parsed;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function sourceFor(
  flagValue: unknown,
  envValue: unknown,
  profileValue: unknown,
): 'flag' | 'env' | 'profile' | 'default' {
  if (optionalString(flagValue)) return 'flag';
  if (optionalString(envValue)) return 'env';
  if (
    optionalString(profileValue) ||
    (profileValue !== undefined && profileValue !== null && typeof profileValue === 'object')
  ) {
    return 'profile';
  }
  return 'default';
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}
