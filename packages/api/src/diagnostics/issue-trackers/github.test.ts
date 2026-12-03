import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GitHubFindingWorkItemAdapter } from './github.js';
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

import type { FindingWorkItem } from '@provon/diagnostics/work-items';

function workItem(provider: FindingWorkItem['provider']): FindingWorkItem {
  const destinations = {
    github: { owner: 'acme', repo: 'app', issueNumber: '42' },
    gitlab: {
      instanceUrl: 'https://gitlab.example.com',
      projectPath: 'acme/app',
      issueIid: '42',
    },
    linear: { teamId: 'team-1', projectId: '' },
    jira: {
      cloudId: 'cloud-1',
      siteUrl: 'https://acme.atlassian.net',
      projectKey: 'ENG',
      issueType: 'Bug',
    },
  };
  return {
    id: 'fwi-1',
    handoffId: 'fh-1',
    findingId: 'fnd-1',
    provider,
    destination: destinations[provider],
    externalId: provider === 'jira' ? '10001' : 'issue-1',
    externalKey: provider === 'github' ? 'acme/app#42' : 'ENG-42',
    url: 'https://example.com/issue',
    status: 'todo',
    nativeStatusId: 'open',
    nativeStatusName: 'Open',
    syncStatus: 'synced',
    remoteUpdatedAt: 1,
    lastSyncedAt: 1,
    lastError: null,
    isPrimary: true,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('GitHubFindingWorkItemAdapter', () => {
  it('keeps GitHub issues planned until linked repair work starts', async () => {
    const options = await adapterOptions(
      'github',
      {
        accountName: 'Acme',
        defaultOwner: 'acme',
        defaultRepo: 'app',
      },
      'github-token',
      async (url) => {
        if (String(url).includes('/search/issues')) return jsonResponse({ items: [] });
        return jsonResponse({
          id: 42,
          number: 42,
          html_url: 'https://github.com/acme/app/issues/42',
          state: 'open',
          updated_at: '2026-08-09T10:00:00Z',
        });
      },
    );
    const adapter = new GitHubFindingWorkItemAdapter(options);

    await expect(adapter.fetch(projectId, workItem('github'))).resolves.toMatchObject({
      status: 'todo',
      verification: 'unverified',
    });
  });
  it('formats GitHub create requests with the correct headers, URL, and marker body', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const options = await adapterOptions(
      'github',
      { accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' },
      'github-token',
      async (url, init) => {
        requests.push({ url: String(url), init });
        return jsonResponse({
          id: 42,
          number: 42,
          html_url: 'https://github.com/acme/app/issues/42',
          state: 'open',
          body: String(init?.body),
          updated_at: '2026-08-09T10:00:00Z',
        });
      },
    );
    const adapter = new GitHubFindingWorkItemAdapter(options);

    await adapter.create(projectId, createRequest());

    const createRequest_ = requests.find((r) => String(r.init?.method) === 'POST');
    expect(createRequest_?.url).toBe('https://api.github.com/repos/acme/app/issues');
    const headers = new Headers(createRequest_?.init?.headers);
    expect(headers.get('authorization')).toBe('Bearer github-token');
    expect(headers.get('accept')).toBe('application/vnd.github+json');
    expect(headers.get('x-github-api-version')).toBe('2022-11-28');
    const body = JSON.parse(String(createRequest_?.init?.body));
    expect(body.title).toBe('[Provon] Timeout');
    expect(body.body).toContain('<!-- provon-work-item:fwi-1 -->');
    expect(body.labels).toEqual(['provon-repair']);
  });
  it('recovers existing GitHub issues by their embedded marker', async () => {
    const marker = '<!-- provon-work-item:fwi-1 -->';
    const options = await adapterOptions(
      'github',
      { accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' },
      'github-token',
      async (url) => {
        if (String(url).includes('/search/issues')) return jsonResponse({ items: [] });
        return jsonResponse([
          {
            id: 7,
            number: 7,
            html_url: 'https://github.com/acme/app/issues/7',
            state: 'open',
            body: `Something\n\n${marker}`,
            updated_at: '2026-08-09T10:00:00Z',
          },
        ]);
      },
    );
    const adapter = new GitHubFindingWorkItemAdapter(options);

    const existing = await adapter.findExisting(projectId, createRequest());

    expect(existing).toMatchObject({
      externalKey: 'acme/app#7',
      url: 'https://github.com/acme/app/issues/7',
      status: 'todo',
    });
  });
  it('throws when GitHub API returns a non-2xx response', async () => {
    const options = await adapterOptions(
      'github',
      { accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' },
      'github-token',
      async () => jsonResponse({ message: 'Bad credentials' }, 401),
    );
    const adapter = new GitHubFindingWorkItemAdapter(options);

    await expect(adapter.create(projectId, createRequest())).rejects.toThrow(
      'GitHub API request failed',
    );
  });
});
