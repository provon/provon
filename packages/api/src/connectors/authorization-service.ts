import { projectConnectorConfig } from './config.js';
import { encryptConnectorSecret } from './secrets.js';
import type { ProjectConnectorConfig, ProjectConnectorKind } from '@provon/connectors/types';
import type { ProjectConnectorsStore } from '@provon/meta-store/connectors/types';

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_API = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
const GITLAB_AUTHORIZE_URL = 'https://gitlab.com/oauth/authorize';
const GITLAB_TOKEN_URL = 'https://gitlab.com/oauth/token';
const GITLAB_API = 'https://gitlab.com/api/v4';
const JIRA_AUTHORIZE_URL = 'https://auth.atlassian.com/authorize';
const JIRA_TOKEN_URL = 'https://auth.atlassian.com/oauth/token';
const JIRA_RESOURCES_URL = 'https://api.atlassian.com/oauth/token/accessible-resources';
const LINEAR_AUTHORIZE_URL = 'https://linear.app/oauth/authorize';
const LINEAR_TOKEN_URL = 'https://api.linear.app/oauth/token';
const LINEAR_GRAPHQL_URL = 'https://api.linear.app/graphql';

const DEFAULT_SCOPES: Record<OAuthConnectorKind, string> = {
  github: 'repo',
  gitlab: 'api',
  jira: 'read:jira-work write:jira-work read:jira-user manage:jira-webhook offline_access',
  linear: 'read,issues:create',
};

const OAUTH_ENV: Record<
  OAuthConnectorKind,
  { clientId: string; clientSecret: string; scopes?: string }
> = {
  github: {
    clientId: 'GITHUB_INTEGRATION_CLIENT_ID',
    clientSecret: 'GITHUB_INTEGRATION_CLIENT_SECRET',
    scopes: 'GITHUB_INTEGRATION_SCOPES',
  },
  gitlab: {
    clientId: 'GITLAB_INTEGRATION_CLIENT_ID',
    clientSecret: 'GITLAB_INTEGRATION_CLIENT_SECRET',
    scopes: 'GITLAB_INTEGRATION_SCOPES',
  },
  jira: {
    clientId: 'JIRA_INTEGRATION_CLIENT_ID',
    clientSecret: 'JIRA_INTEGRATION_CLIENT_SECRET',
    scopes: 'JIRA_INTEGRATION_SCOPES',
  },
  linear: {
    clientId: 'LINEAR_INTEGRATION_CLIENT_ID',
    clientSecret: 'LINEAR_INTEGRATION_CLIENT_SECRET',
    scopes: 'LINEAR_INTEGRATION_SCOPES',
  },
};

const OAUTH_CONNECTOR_KINDS = new Set<ProjectConnectorKind>(['github', 'gitlab', 'jira', 'linear']);

export type OAuthConnectorKind = Extract<
  ProjectConnectorKind,
  'github' | 'gitlab' | 'jira' | 'linear'
>;

export class ConnectorAuthorizationNotConfiguredError extends Error {
  constructor(readonly kind: OAuthConnectorKind) {
    super(`${kind} connector authorization is not configured`);
  }
}

export interface ProjectConnectorAuthorizationServiceOptions {
  projectConnectorsStore: ProjectConnectorsStore;
  credentialSecretKey: string;
  env: Record<string, string | undefined>;
  fetch?: typeof fetch;
}

export class ProjectConnectorAuthorizationService {
  private readonly store: ProjectConnectorsStore;
  private readonly credentialSecretKey: string;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ProjectConnectorAuthorizationServiceOptions) {
    this.store = options.projectConnectorsStore;
    this.credentialSecretKey = options.credentialSecretKey;
    this.env = options.env;
    this.fetchImpl = options.fetch ?? fetch;
  }

  supports(kind: ProjectConnectorKind): kind is OAuthConnectorKind {
    return OAUTH_CONNECTOR_KINDS.has(kind);
  }

  isConfigured(kind: OAuthConnectorKind): boolean {
    return this.oauthEnv(kind) !== null;
  }

  authorizeUrl(input: {
    kind: OAuthConnectorKind;
    state: string;
    redirectUri: string;
  }): string | null {
    const env = this.oauthEnv(input.kind);
    if (!env) return null;
    switch (input.kind) {
      case 'github':
        return authorizeUrl(GITHUB_AUTHORIZE_URL, {
          client_id: env.clientId,
          redirect_uri: input.redirectUri,
          scope: env.scopes,
          state: input.state,
          allow_signup: 'false',
        });
      case 'gitlab':
        return authorizeUrl(GITLAB_AUTHORIZE_URL, {
          client_id: env.clientId,
          redirect_uri: input.redirectUri,
          response_type: 'code',
          scope: env.scopes,
          state: input.state,
        });
      case 'jira':
        return authorizeUrl(JIRA_AUTHORIZE_URL, {
          audience: 'api.atlassian.com',
          client_id: env.clientId,
          scope: env.scopes,
          redirect_uri: input.redirectUri,
          state: input.state,
          response_type: 'code',
          prompt: 'consent',
        });
      case 'linear':
        return authorizeUrl(LINEAR_AUTHORIZE_URL, {
          client_id: env.clientId,
          redirect_uri: input.redirectUri,
          response_type: 'code',
          scope: env.scopes,
          state: input.state,
          actor: 'application',
        });
    }
  }

  async completeOAuth(input: {
    projectId: string;
    kind: OAuthConnectorKind;
    code: string;
    redirectUri: string;
  }): Promise<void> {
    const env = this.oauthEnv(input.kind);
    if (!env) throw new ConnectorAuthorizationNotConfiguredError(input.kind);
    switch (input.kind) {
      case 'github':
        return this.completeGithubOAuth(input, env);
      case 'gitlab':
        return this.completeGitlabOAuth(input, env);
      case 'jira':
        return this.completeJiraOAuth(input, env);
      case 'linear':
        return this.completeLinearOAuth(input, env);
    }
  }

  private oauthEnv(kind: OAuthConnectorKind): OAuthEnv | null {
    const vars = OAUTH_ENV[kind];
    const clientId = this.env[vars.clientId]?.trim();
    const clientSecret = this.env[vars.clientSecret]?.trim();
    if (!clientId || !clientSecret) return null;
    const scopes = vars.scopes
      ? (this.env[vars.scopes]?.trim() ?? DEFAULT_SCOPES[kind])
      : DEFAULT_SCOPES[kind];
    return { clientId, clientSecret, scopes };
  }

  private async completeGithubOAuth(
    input: { projectId: string; code: string; redirectUri: string },
    env: OAuthEnv,
  ): Promise<void> {
    const payload = await this.jsonRequest<{
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      token_type?: string;
      error?: string;
    }>(GITHUB_TOKEN_URL, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        client_id: env.clientId,
        client_secret: env.clientSecret,
        code: input.code,
        redirect_uri: input.redirectUri,
      }),
    });
    const token = requireString(
      payload.access_token,
      payload.error ?? 'GitHub returned no access token',
    );
    const login = await this.fetchGithubViewer(token);
    await this.saveIntegration(input.projectId, 'github', {
      secret: JSON.stringify(tokenBundle(payload)),
      config: { accountName: login ?? '', defaultOwner: login ?? '', defaultRepo: '' },
    });
  }

  private async completeGitlabOAuth(
    input: { projectId: string; code: string; redirectUri: string },
    env: OAuthEnv,
  ): Promise<void> {
    const payload = await this.formRequest<{
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      token_type?: string;
      error?: string;
      error_description?: string;
    }>(GITLAB_TOKEN_URL, {
      client_id: env.clientId,
      client_secret: env.clientSecret,
      code: input.code,
      grant_type: 'authorization_code',
      redirect_uri: input.redirectUri,
    });
    const token = requireString(
      payload.access_token,
      payload.error_description ?? payload.error ?? 'GitLab returned no access token',
    );
    const user = await this.fetchGitlabViewer(token);
    await this.saveIntegration(input.projectId, 'gitlab', {
      secret: JSON.stringify(tokenBundle(payload)),
      config: {
        instanceUrl: 'https://gitlab.com',
        accountName: user?.name ?? user?.username ?? '',
        defaultNamespace: user?.username ?? '',
        defaultProject: '',
      },
    });
  }

  private async completeJiraOAuth(
    input: { projectId: string; code: string; redirectUri: string },
    env: OAuthEnv,
  ): Promise<void> {
    const payload = await this.jsonRequest<{
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      token_type?: string;
      error?: string;
      error_description?: string;
    }>(JIRA_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: env.clientId,
        client_secret: env.clientSecret,
        code: input.code,
        redirect_uri: input.redirectUri,
      }),
    });
    const token = requireString(
      payload.access_token,
      payload.error_description ?? payload.error ?? 'Jira returned no access token',
    );
    const resource = await this.fetchJiraResource(token);
    await this.saveIntegration(input.projectId, 'jira', {
      secret: JSON.stringify({ ...tokenBundle(payload), cloud_id: resource?.id ?? null }),
      config: {
        siteUrl: resource?.url ?? '',
        defaultProjectKey: '',
        defaultIssueType: 'Bug',
      },
    });
  }

  private async completeLinearOAuth(
    input: { projectId: string; code: string; redirectUri: string },
    env: OAuthEnv,
  ): Promise<void> {
    const payload = await this.formRequest<{
      access_token?: string;
      token_type?: string;
      scope?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    }>(LINEAR_TOKEN_URL, {
      grant_type: 'authorization_code',
      client_id: env.clientId,
      client_secret: env.clientSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
    });
    const token = requireString(
      payload.access_token,
      payload.error_description ?? payload.error ?? 'Linear returned no access token',
    );
    const workspaceName = await this.fetchLinearWorkspaceName(token);
    await this.saveIntegration(input.projectId, 'linear', {
      secret: JSON.stringify(tokenBundle(payload)),
      config: {
        workspaceName: workspaceName ?? '',
        defaultTeamId: '',
        defaultProjectId: '',
      },
    });
  }

  private async saveIntegration(
    projectId: string,
    kind: OAuthConnectorKind,
    input: { secret: string; config: ProjectConnectorConfig },
  ): Promise<void> {
    const existing = await this.store.getCredential({ projectId, kind });
    const encryptedSecret = await encryptConnectorSecret({
      authSecret: this.credentialSecretKey,
      projectId,
      kind,
      secret: input.secret,
    });
    await this.store.upsert({
      projectId,
      kind,
      enabled: true,
      config: { ...projectConnectorConfig(kind, mergeConfig(existing?.config, input.config)) },
      encryptedSecret,
    });
  }

  private async fetchGithubViewer(token: string): Promise<string | null> {
    try {
      const response = await this.fetchImpl(`${GITHUB_API}/user`, {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': GITHUB_API_VERSION,
        },
      });
      if (!response.ok) return null;
      const user = (await response.json()) as { login?: string };
      return user.login ?? null;
    } catch {
      return null;
    }
  }

  private async fetchGitlabViewer(
    token: string,
  ): Promise<{ username: string | null; name: string | null } | null> {
    try {
      const response = await this.fetchImpl(`${GITLAB_API}/user`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      });
      if (!response.ok) return null;
      const user = (await response.json()) as { username?: string; name?: string };
      return {
        username: user.username?.trim() || null,
        name: user.name?.trim() || null,
      };
    } catch {
      return null;
    }
  }

  private async fetchJiraResource(token: string): Promise<{ id: string; url: string } | null> {
    try {
      const response = await this.fetchImpl(JIRA_RESOURCES_URL, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      });
      if (!response.ok) return null;
      const resources = (await response.json()) as Array<{ id?: string; url?: string }>;
      const resource = resources.find((item) => item.id && item.url);
      return resource?.id && resource.url ? { id: resource.id, url: resource.url } : null;
    } catch {
      return null;
    }
  }

  private async fetchLinearWorkspaceName(token: string): Promise<string | null> {
    try {
      const response = await this.fetchImpl(LINEAR_GRAPHQL_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          query: 'query ProvonLinearWorkspace { organization { name } viewer { name } }',
        }),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as {
        data?: { organization?: { name?: string }; viewer?: { name?: string } };
      };
      return body.data?.organization?.name ?? body.data?.viewer?.name ?? null;
    } catch {
      return null;
    }
  }

  private async jsonRequest<T>(url: string, init: RequestInit): Promise<T> {
    const response = await this.fetchImpl(url, init);
    const body = (await response.json().catch(() => null)) as
      | (T & { error?: string; error_description?: string; message?: string })
      | null;
    if (!response.ok) {
      const message = body?.error_description ?? body?.message ?? body?.error;
      throw new Error(
        `${url} failed with status ${response.status}${message ? `: ${message}` : ''}`,
      );
    }
    if (!body) throw new Error(`${url} returned an empty response`);
    return body;
  }

  private async formRequest<T>(
    url: string,
    body: Record<string, string>,
    headers: Record<string, string> = {},
  ): Promise<T> {
    return this.jsonRequest<T>(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...headers,
      },
      body: new URLSearchParams(body),
    });
  }
}

interface OAuthEnv {
  clientId: string;
  clientSecret: string;
  scopes: string;
}

function authorizeUrl(base: string, params: Record<string, string>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  return `${base}?${search.toString()}`;
}

function requireString(value: unknown, message: string): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  throw new Error(message);
}

function tokenBundle(payload: {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
}): Record<string, unknown> {
  return {
    access_token: payload.access_token ?? '',
    ...(payload.refresh_token ? { refresh_token: payload.refresh_token } : {}),
    ...(payload.expires_in ? { expires_at: Date.now() + payload.expires_in * 1000 } : {}),
    ...(payload.scope ? { scope: payload.scope } : {}),
    ...(payload.token_type ? { token_type: payload.token_type } : {}),
  };
}

function mergeConfig(
  existing: Record<string, unknown> | undefined,
  next: ProjectConnectorConfig,
): ProjectConnectorConfig {
  const merged: Record<string, unknown> = {
    ...((existing as unknown as Record<string, unknown> | undefined) ?? {}),
  };
  for (const [key, value] of Object.entries(next as unknown as Record<string, unknown>)) {
    if (value === '' && typeof merged[key] === 'string' && merged[key]) continue;
    merged[key] = value;
  }
  return merged as unknown as ProjectConnectorConfig;
}
