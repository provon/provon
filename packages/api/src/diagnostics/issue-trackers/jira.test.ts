import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JiraFindingWorkItemAdapter, jiraWorkItemLabel, markdownToAdf } from './jira.js';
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

describe('JiraFindingWorkItemAdapter', () => {
  it('creates Jira issues with ADF and maps fixed Done states', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        expect(body.fields.description).toMatchObject({ type: 'doc', version: 1 });
        expect(body.properties[0]).toMatchObject({ key: 'provon.artifact' });
        return jsonResponse({ id: '10001', key: 'ENG-42' }, 201);
      }
      return jsonResponse({
        id: '10001',
        key: 'ENG-42',
        fields: {
          updated: '2026-08-09T10:00:00.000+0000',
          status: {
            id: 'done-1',
            name: 'Done',
            statusCategory: { key: 'done' },
          },
          resolution: { name: 'Fixed' },
        },
      });
    });
    const options = await adapterOptions(
      'jira',
      {
        siteUrl: 'https://acme.atlassian.net',
        defaultProjectKey: 'ENG',
        defaultIssueType: 'Bug',
      },
      JSON.stringify({ access_token: 'jira-token', cloud_id: 'cloud-1' }),
      fetchMock,
    );
    const adapter = new JiraFindingWorkItemAdapter(options);

    const result = await adapter.create(projectId, createRequest());

    expect(result).toMatchObject({
      externalKey: 'ENG-42',
      status: 'done',
    });
  });
  it('formats Jira create requests with ADF description, hashed label, and artifact property', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const markerLabel = await jiraWorkItemLabel('fwi-1');
    const options = await adapterOptions(
      'jira',
      {
        siteUrl: 'https://acme.atlassian.net',
        defaultProjectKey: 'ENG',
        defaultIssueType: 'Bug',
      },
      JSON.stringify({ access_token: 'jira-token', cloud_id: 'cloud-1' }),
      async (url, init) => {
        requests.push({ url: String(url), init });
        if (init?.method === 'POST') {
          return jsonResponse({ id: '10001', key: 'ENG-42' }, 201);
        }
        return jsonResponse({
          id: '10001',
          key: 'ENG-42',
          fields: {
            updated: '2026-08-09T10:00:00.000+0000',
            status: { id: '1', name: 'Open', statusCategory: { key: 'new' } },
          },
        });
      },
    );
    const adapter = new JiraFindingWorkItemAdapter(options);

    await adapter.create(projectId, createRequest());

    const createRequest_ = requests.find((r) => String(r.init?.method) === 'POST');
    expect(createRequest_?.url).toBe('https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/issue');
    const body = JSON.parse(String(createRequest_?.init?.body));
    expect(body.fields.project.key).toBe('ENG');
    expect(body.fields.issuetype.name).toBe('Bug');
    expect(body.fields.description).toMatchObject({ type: 'doc', version: 1 });
    expect(body.fields.labels).toContain(markerLabel);
    expect(body.properties[0]).toMatchObject({
      key: 'provon.artifact',
      value: { handoffId: 'fwi-1' },
    });
  });
  it('recovers existing Jira issues by their provon label', async () => {
    const markerLabel = await jiraWorkItemLabel('fwi-1');
    const options = await adapterOptions(
      'jira',
      {
        siteUrl: 'https://acme.atlassian.net',
        defaultProjectKey: 'ENG"PROJ',
        defaultIssueType: 'Bug',
      },
      JSON.stringify({ access_token: 'jira-token', cloud_id: 'cloud-1' }),
      async (url, init) => {
        expect(String(url)).toBe('https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/search/jql');
        const body = JSON.parse(String(init?.body));
        expect(body.jql).toBe(`project = "ENG\\"PROJ" AND labels = "${markerLabel}"`);
        return jsonResponse({
          issues: [
            {
              id: '10001',
              key: 'ENG-42',
              fields: {
                updated: '2026-08-09T10:00:00.000+0000',
                status: { id: '1', name: 'Open', statusCategory: { key: 'new' } },
              },
            },
          ],
        });
      },
    );
    const adapter = new JiraFindingWorkItemAdapter(options);

    const existing = await adapter.findExisting(projectId, createRequest());

    expect(existing).toMatchObject({
      externalKey: 'ENG-42',
      status: 'todo',
    });
  });
  it('throws when Jira API returns an error', async () => {
    const options = await adapterOptions(
      'jira',
      {
        siteUrl: 'https://acme.atlassian.net',
        defaultProjectKey: 'ENG',
        defaultIssueType: 'Bug',
      },
      JSON.stringify({ access_token: 'jira-token', cloud_id: 'cloud-1' }),
      async () => jsonResponse({ errorMessages: ['Issue does not exist'] }, 404),
    );
    const adapter = new JiraFindingWorkItemAdapter(options);

    await expect(adapter.create(projectId, createRequest())).rejects.toThrow(
      'Jira API request failed',
    );
  });
  it('rejects Jira work items when the site URL is not configured', async () => {
    const options = await adapterOptions(
      'jira',
      {
        siteUrl: '',
        defaultProjectKey: 'ENG',
        defaultIssueType: 'Bug',
      },
      JSON.stringify({ access_token: 'jira-token', cloud_id: 'cloud-1' }),
      vi.fn(),
    );
    const adapter = new JiraFindingWorkItemAdapter(options);

    await expect(adapter.create(projectId, createRequest())).rejects.toThrow(
      'Jira integration has no configured site URL',
    );
  });
  describe('markdownToAdf', () => {
    it('converts headings and paragraphs to ADF', () => {
      const adf = markdownToAdf('# Title\n\nSome body');
      expect(adf).toMatchObject({
        type: 'doc',
        version: 1,
        content: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
          { type: 'paragraph', content: [] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Some body' }] },
        ],
      });
    });

    it('ensures an empty body still has a valid ADF paragraph', () => {
      const adf = markdownToAdf('');
      expect(adf).toMatchObject({
        type: 'doc',
        version: 1,
        content: [{ type: 'paragraph', content: [] }],
      });
    });
  });
});
