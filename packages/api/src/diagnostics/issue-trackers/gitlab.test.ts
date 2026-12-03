import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GitLabFindingWorkItemAdapter } from './gitlab.js';
import { createClient, type Client } from '@libsql/client';
import { encryptConnectorSecret } from '../../connectors/secrets.js';
import type {
  GitHubConnectorConfig,
  GitLabConnectorConfig,
  LinearConnectorConfig,
  JiraConnectorConfig,
} from '../../connectors/types.js';
import { createMetaDb } from '@provon/meta-store/db/meta-db';
import { createDrizzleProjectConnectorsStore } from '@provon/meta-store/connectors/store';

const authSecret = 'integration-test-secret';
const projectId = 'project-1';
const sqlClients: Client[] = [];

function closeClients() {
  for (const client of sqlClients.splice(0)) client.close();
}

afterEach(closeClients);

async function applyFormalMetaStoreSchema(client: Client): Promise<void> {
  const resolvedModule = await import.meta.resolve('@provon/meta-store/db/meta-db');
  const packageRoot = dirname(dirname(dirname(fileURLToPath(resolvedModule))));
  const migrationsDir = join(packageRoot, 'drizzle');
  const migrationFiles = readdirSync(migrationsDir, { encoding: 'utf8' })
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
  for (const migrationFile of migrationFiles) {
    const statements = readFileSync(join(migrationsDir, migrationFile), 'utf8')
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) await client.execute(statement);
  }
  await client.executeMultiple(`
    INSERT INTO organizations (id, slug, name, kind, created_at, updated_at)
    VALUES ('org-1', 'org-1', 'Test Organization', 'standard', 1, 1);
    INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
    VALUES ('project-1', 'org-1', 'project-1', 'Test Project', 1, 1);
  `);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function adapterOptions<K extends 'github' | 'gitlab' | 'linear' | 'jira'>(
  kind: K,
  config: K extends 'github'
    ? GitHubConnectorConfig
    : K extends 'gitlab'
      ? GitLabConnectorConfig
      : K extends 'linear'
        ? LinearConnectorConfig
        : JiraConnectorConfig,
  secret: string,
  fetchImpl: typeof fetch,
  env: Record<string, string | undefined> = {},
) {
  const client = createClient({ url: 'file::memory:' });
  sqlClients.push(client);
  await applyFormalMetaStoreSchema(client);
  const encryptedSecret = await encryptConnectorSecret({ authSecret, projectId, kind, secret });
  await client.execute({
    sql: `INSERT INTO project_integrations
      (project_id, kind, enabled, status, config_json, encrypted_secret, created_at, updated_at)
      VALUES (?, ?, 1, 'configured', ?, ?, 1, 1)`,
    args: [projectId, kind, JSON.stringify(config), encryptedSecret],
  });
  const db = createMetaDb(client);
  return {
    projectConnectorsStore: createDrizzleProjectConnectorsStore({ db }),
    credentialSecretKey: authSecret,
    fetch: fetchImpl,
    env,
  };
}

function createRequest() {
  return {
    handoffId: 'fwi-1',
    destination: {},
    title: '[Provon] Timeout',
    body: '## Goal\n\nFix the timeout.',
    labels: ['provon-repair'],
  };
}

describe('GitLabFindingWorkItemAdapter', () => {
  it('creates GitLab issues with a recoverable work item marker', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.description).toContain('provon-work-item:fwi-1');
      return jsonResponse({
        id: 100,
        iid: 42,
        state: 'opened',
        description: body.description,
        web_url: 'https://gitlab.example.com/acme/app/-/issues/42',
        updated_at: '2026-08-09T10:00:00Z',
        labels: ['provon-repair'],
      });
    });
    const options = await adapterOptions(
      'gitlab',
      {
        instanceUrl: 'https://gitlab.example.com',
        accountName: 'Acme',
        defaultNamespace: 'acme',
        defaultProject: 'app',
      },
      'glpat-token',
      fetchMock,
    );
    const adapter = new GitLabFindingWorkItemAdapter(options);

    const result = await adapter.create(projectId, createRequest());

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://gitlab.example.com/api/v4/projects/acme%2Fapp/issues',
    );
    expect(result).toMatchObject({
      destination: {
        instanceUrl: 'https://gitlab.example.com',
        projectPath: 'acme/app',
        issueIid: '42',
      },
      externalKey: 'acme/app#42',
      status: 'todo',
    });
  });
  it('formats GitLab create requests with a comma-separated label string', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const options = await adapterOptions(
      'gitlab',
      {
        instanceUrl: 'https://gitlab.example.com',
        accountName: 'Acme',
        defaultNamespace: 'acme',
        defaultProject: 'app',
      },
      'glpat-token',
      async (url, init) => {
        requests.push({ url: String(url), init });
        return jsonResponse({
          id: 100,
          iid: 42,
          state: 'opened',
          description: String(init?.body),
          web_url: 'https://gitlab.example.com/acme/app/-/issues/42',
          updated_at: '2026-08-09T10:00:00Z',
          labels: ['provon-repair'],
        });
      },
    );
    const adapter = new GitLabFindingWorkItemAdapter(options);

    await adapter.create(projectId, createRequest());

    expect(requests[0]?.url).toBe('https://gitlab.example.com/api/v4/projects/acme%2Fapp/issues');
    const headers = new Headers(requests[0]?.init?.headers);
    expect(headers.get('authorization')).toBe('Bearer glpat-token');
    const body = JSON.parse(String(requests[0]?.init?.body));
    expect(body.description).toContain('<!-- provon-work-item:fwi-1 -->');
    expect(body.labels).toBe('provon-repair');
  });
  it('recovers existing GitLab issues by searching their description marker', async () => {
    const marker = '<!-- provon-work-item:fwi-1 -->';
    const options = await adapterOptions(
      'gitlab',
      {
        instanceUrl: 'https://gitlab.example.com',
        accountName: 'Acme',
        defaultNamespace: 'acme',
        defaultProject: 'app',
      },
      'glpat-token',
      async (url) => {
        expect(String(url)).toContain(
          `/api/v4/projects/acme%2Fapp/issues?scope=all&state=all&in=description&search=${encodeURIComponent(marker)}`,
        );
        return jsonResponse([
          {
            id: 100,
            iid: 42,
            state: 'opened',
            description: `Something\n\n${marker}`,
            web_url: 'https://gitlab.example.com/acme/app/-/issues/42',
            updated_at: '2026-08-09T10:00:00Z',
            labels: [],
          },
        ]);
      },
    );
    const adapter = new GitLabFindingWorkItemAdapter(options);

    const existing = await adapter.findExisting(projectId, createRequest());

    expect(existing).toMatchObject({
      externalKey: 'acme/app#42',
      status: 'todo',
    });
  });
  it('throws when GitLab API returns an error', async () => {
    const options = await adapterOptions(
      'gitlab',
      {
        instanceUrl: 'https://gitlab.example.com',
        accountName: 'Acme',
        defaultNamespace: 'acme',
        defaultProject: 'app',
      },
      'glpat-token',
      async () => jsonResponse({ message: 'Unauthorized' }, 401),
    );
    const adapter = new GitLabFindingWorkItemAdapter(options);

    await expect(adapter.create(projectId, createRequest())).rejects.toThrow(
      'GitLab API request failed',
    );
  });
});
