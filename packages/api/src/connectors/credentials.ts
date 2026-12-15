import { normalizedBaseUrl } from './base-url.js';
import { projectConnectorConfig } from './config.js';
import { decryptConnectorSecret, encryptConnectorSecret } from './secrets.js';
import type {
  GitLabConnectorConfig,
  ProjectConnectorKind,
  ConnectorConfigByKind,
} from '@provon/connectors/types';
import type { ProjectConnectorsStore } from '@provon/meta-store/connectors/types';
import { isRecord } from '../http/request/payload.js';

export interface ResolvedConnectorCredential<K extends ProjectConnectorKind> {
  config: ConnectorConfigByKind[K];
  token: string;
  metadata: Record<string, unknown>;
}

export interface ConnectorCredentialBrokerOptions {
  projectConnectorsStore: ProjectConnectorsStore;
  credentialSecretKey: string;
  allowPrivateBaseUrls?: boolean;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  clock?: () => number;
}

const TOKEN_REFRESH_SKEW_MS = 60_000;

export class ConnectorCredentialBroker {
  private readonly fetchImpl: typeof fetch;
  private readonly clock: () => number;
  private readonly env: Record<string, string | undefined>;

  constructor(private readonly opts: ConnectorCredentialBrokerOptions) {
    this.fetchImpl = opts.fetch ?? fetch;
    this.clock = opts.clock ?? Date.now;
    this.env = opts.env ?? {};
  }

  async load<K extends ProjectConnectorKind>(
    projectId: string,
    kind: K,
  ): Promise<ResolvedConnectorCredential<K>> {
    const loaded = await this.read(projectId, kind);
    if (!requiresRefresh(loaded.metadata, this.clock())) return loaded;
    const refreshToken = stringValue(loaded.metadata.refresh_token);
    if (!refreshToken) {
      throw new Error(`${kind} integration credential expired; reconnect the integration`);
    }
    try {
      const refreshed = await this.refresh(kind, loaded.config, refreshToken);
      const bundle = {
        ...loaded.metadata,
        ...refreshed,
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token ?? refreshToken,
        expires_at: refreshed.expires_in
          ? this.clock() + refreshed.expires_in * 1000
          : loaded.metadata.expires_at,
      };
      const encryptedSecret = await encryptConnectorSecret({
        authSecret: this.opts.credentialSecretKey,
        projectId,
        kind,
        secret: JSON.stringify(bundle),
      });
      const saved = await this.opts.projectConnectorsStore.compareAndSwapSecret({
        projectId,
        kind,
        expectedEncryptedSecret: loaded.encryptedSecret,
        encryptedSecret,
        updatedAt: this.clock(),
      });
      if (!saved) return this.read(projectId, kind);
      return {
        config: loaded.config,
        token: refreshed.access_token,
        metadata: bundle,
      };
    } catch (error) {
      const latest = await this.read(projectId, kind);
      if (
        latest.encryptedSecret !== loaded.encryptedSecret &&
        !requiresRefresh(latest.metadata, this.clock())
      ) {
        return latest;
      }
      throw error;
    }
  }

  private async read<K extends ProjectConnectorKind>(
    projectId: string,
    kind: K,
  ): Promise<
    ResolvedConnectorCredential<K> & {
      encryptedSecret: string;
    }
  > {
    const integration = await this.opts.projectConnectorsStore.getCredential({
      projectId,
      kind,
    });
    if (!integration?.enabled) throw new Error(`${kind} integration is not enabled`);
    if (!integration.encryptedSecret) {
      throw new Error(`${kind} integration has no saved credential`);
    }
    const secret = await decryptConnectorSecret({
      authSecret: this.opts.credentialSecretKey,
      projectId,
      kind,
      encryptedSecret: integration.encryptedSecret,
    });
    const parsed = parseCredential(secret);
    return {
      config: projectConnectorConfig(kind, integration.config),
      token: parsed.token,
      metadata: parsed.metadata,
      encryptedSecret: integration.encryptedSecret,
    };
  }

  private async refresh<K extends ProjectConnectorKind>(
    kind: K,
    config: ConnectorConfigByKind[K],
    refreshToken: string,
  ): Promise<OAuthRefreshResponse> {
    if (kind === 'gitlab') {
      const env = oauthEnvironment(this.env, 'GITLAB');
      const instanceUrl = normalizedBaseUrl(
        (config as GitLabConnectorConfig).instanceUrl,
        this.opts.allowPrivateBaseUrls,
      );
      return this.refreshRequest(`${instanceUrl}/oauth/token`, {
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: env.clientId,
          client_secret: env.clientSecret,
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        }),
      });
    }
    if (kind === 'jira') {
      const env = oauthEnvironment(this.env, 'JIRA');
      return this.refreshRequest('https://auth.atlassian.com/oauth/token', {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: env.clientId,
          client_secret: env.clientSecret,
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        }),
      });
    }
    throw new Error(`${kind} integration credential cannot be refreshed automatically`);
  }

  private async refreshRequest(
    url: string,
    input: Pick<RequestInit, 'headers' | 'body'>,
  ): Promise<OAuthRefreshResponse> {
    const response = await this.fetchImpl(url, { ...input, method: 'POST' });
    const body = (await response.json().catch(() => null)) as
      | (Partial<OAuthRefreshResponse> & {
          error?: string;
          error_description?: string;
        })
      | null;
    if (!response.ok || !body?.access_token) {
      const detail = body?.error_description ?? body?.error;
      throw new Error(
        `OAuth token refresh failed with status ${response.status}${detail ? `: ${detail}` : ''}`,
      );
    }
    return {
      access_token: body.access_token,
      ...(body.refresh_token ? { refresh_token: body.refresh_token } : {}),
      ...(body.expires_in ? { expires_in: body.expires_in } : {}),
      ...(body.scope ? { scope: body.scope } : {}),
      ...(body.token_type ? { token_type: body.token_type } : {}),
    };
  }
}

interface OAuthRefreshResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
}

function parseCredential(secret: string): {
  token: string;
  metadata: Record<string, unknown>;
} {
  const trimmed = secret.trim();
  if (!trimmed) throw new Error('integration credential is empty');
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (isRecord(parsed)) {
      const token = stringValue(parsed.access_token) ?? stringValue(parsed.token);
      if (token) return { token, metadata: parsed };
    }
  } catch {
    // Personal access tokens are stored as raw strings.
  }
  return { token: trimmed, metadata: {} };
}

function requiresRefresh(metadata: Record<string, unknown>, now: number): boolean {
  const expiresAt = numberValue(metadata.expires_at);
  return expiresAt !== null && expiresAt <= now + TOKEN_REFRESH_SKEW_MS;
}

function oauthEnvironment(
  env: Record<string, string | undefined>,
  provider: 'GITLAB' | 'JIRA',
): { clientId: string; clientSecret: string } {
  const clientId = env[`${provider}_INTEGRATION_CLIENT_ID`]?.trim();
  const clientSecret = env[`${provider}_INTEGRATION_CLIENT_SECRET`]?.trim();
  if (!clientId || !clientSecret) {
    throw new Error(`${provider.toLowerCase()} OAuth client is not configured`);
  }
  return { clientId, clientSecret };
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
