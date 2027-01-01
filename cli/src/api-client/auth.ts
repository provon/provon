import {
  PROVON_CLI_CLIENT_ID,
  PROVON_ACCESS_TOKEN_PREFIX,
  PROVON_REFRESH_TOKEN_PREFIX,
} from '@provon/auth/oauth/grant-store';
import { USER_ACCESS_TOKEN_PATH } from '@provon/auth/paths';
import { taskTraceConfigFromEnv } from '@provon/observability/trace/task-telemetry';
import { optionalString } from '../parsing.js';
import { CliApiError, CliConfigError, errorMessage } from '../cli-errors.js';
import {
  DEFAULT_API_URL,
  defaultOtelUrlForApiUrl,
  readAuthProfile,
  updateAuthProfile,
  type AuthCredential,
  type AuthStore,
  type UserAccessCredential,
} from '../auth-store.js';
import type { CliApiClientOptions } from './base-client.js';

interface HookConnection {
  apiUrl?: string;
  apiKey: string;
}

function hookConnection(env: Record<string, string | undefined>): HookConnection | null {
  const raw = optionalString(env['PROVON_TRACE_CONFIG']);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    const elements = Array.isArray(parsed) ? parsed : [parsed];
    for (const element of elements) {
      if (!element || typeof element !== 'object' || Array.isArray(element)) continue;
      const record = element as Record<string, unknown>;
      const apiUrl = optionalString(record['api_url'] ?? record['apiUrl']);
      const apiKey = optionalString(record['api_key'] ?? record['apiKey']);
      if (apiKey) {
        return {
          ...(apiUrl ? { apiUrl } : {}),
          apiKey,
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function resolveApiClientOptions(input: {
  apiKey?: string;
  projectId?: string;
  organizationId?: string;
  profile?: string;
  env: Record<string, string | undefined>;
  fetchImpl: typeof fetch;
  authStore: AuthStore;
}): Promise<CliApiClientOptions> {
  const auth = await readAuthProfile({
    store: input.authStore,
    env: input.env,
    profile: input.profile,
  });
  const task = taskTraceConfigFromEnv(input.env);
  const hook = task ? null : hookConnection(input.env);
  const apiUrl =
    optionalString(task?.api_url) ??
    optionalString(input.env['PROVON_API_URL']) ??
    hook?.apiUrl ??
    auth.profile?.apiUrl;
  const resolvedApiUrl = stripTrailingSlash(apiUrl ?? DEFAULT_API_URL);
  const apiKeyOverride =
    optionalString(task?.api_key) ??
    optionalString(input.apiKey) ??
    optionalString(input.env['PROVON_API_KEY']) ??
    hook?.apiKey;
  let credential: AuthCredential | undefined = apiKeyOverride
    ? { type: 'project_api_key', apiKey: apiKeyOverride }
    : auth.profile?.credential;
  if (
    credential?.type === 'user_access' &&
    credential.accessTokenExpiresAt <= Date.now() + 30_000
  ) {
    credential = await refreshUserAccessCredential({
      credential,
      apiUrl: resolvedApiUrl,
      fetchImpl: input.fetchImpl,
    });
    await updateAuthProfile({
      store: input.authStore,
      env: input.env,
      profileName: auth.profileName,
      update: { credential },
    });
  }
  const projectId =
    task?.project_id ??
    optionalString(input.projectId) ??
    optionalString(input.env['PROVON_PROJECT_ID']) ??
    (hook ? undefined : auth.profile?.projectId);
  const organizationId =
    optionalString(input.organizationId) ??
    optionalString(input.env['PROVON_ORG_ID']) ??
    auth.profile?.organizationId;
  if (!credential) {
    throw new CliConfigError(
      'auth.missing_credential',
      'Missing credentials. Run "provon auth login" or provide a project API key.',
    );
  }
  return {
    apiUrl: resolvedApiUrl,
    otlpTracesUrl: resolveOtlpTracesUrl({
      apiUrl: resolvedApiUrl,
      otelUrl: optionalString(input.env['PROVON_OTEL_URL']) ?? auth.profile?.otelUrl,
    }),
    accessToken: credential.type === 'project_api_key' ? credential.apiKey : credential.accessToken,
    credentialType: credential.type,
    ...(projectId ? { projectId } : {}),
    ...(organizationId ? { organizationId } : {}),
    fetchImpl: input.fetchImpl,
  };
}

async function refreshUserAccessCredential(input: {
  credential: UserAccessCredential;
  apiUrl: string;
  fetchImpl: typeof fetch;
}): Promise<UserAccessCredential> {
  if (input.credential.refreshTokenExpiresAt <= Date.now()) {
    throw new CliConfigError(
      'auth.session_expired',
      'CLI session expired. Run "provon auth login" again.',
    );
  }

  let response: Response;
  try {
    response = await input.fetchImpl(new URL(USER_ACCESS_TOKEN_PATH, input.apiUrl), {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: PROVON_CLI_CLIENT_ID,
        refresh_token: input.credential.refreshToken,
      }),
    });
  } catch (error) {
    throw new CliApiError(`Failed to refresh CLI session: ${errorMessage(error)}`, {
      code: 'auth.refresh_failed',
      retryable: true,
    });
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new CliConfigError(
      'auth.session_expired',
      oauthErrorDescription(body) ?? 'CLI session expired. Run "provon auth login" again.',
    );
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw invalidRefreshResponse();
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
    throw invalidRefreshResponse();
  }
  const now = Date.now();
  return {
    type: 'user_access',
    accessToken,
    accessTokenExpiresAt: now + expiresIn * 1000,
    refreshToken,
    refreshTokenExpiresAt: now + refreshExpiresIn * 1000,
  };
}

function invalidRefreshResponse(): CliApiError {
  return new CliApiError('Provon returned an invalid CLI refresh response.', {
    code: 'auth.invalid_refresh_response',
    retryable: false,
  });
}

function oauthErrorDescription(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  return optionalString((body as Record<string, unknown>)['error_description']);
}

function resolveOtlpTracesUrl(input: { apiUrl: string; otelUrl?: string }): string {
  const explicitOtelUrl = optionalString(input.otelUrl);
  if (explicitOtelUrl) return tracesEndpointFromOtelUrl(explicitOtelUrl);
  return tracesEndpointFromOtelUrl(defaultOtelUrlForApiUrl(input.apiUrl));
}

function tracesEndpointFromOtelUrl(value: string): string {
  const normalized = stripTrailingSlash(value);
  return normalized.endsWith('/traces') ? normalized : `${normalized}/traces`;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}
