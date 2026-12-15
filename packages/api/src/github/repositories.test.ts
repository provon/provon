import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GitHubRepositoryService } from './repositories.js';
import { createClient, type Client } from '@libsql/client';
import { encryptConnectorSecret } from '../connectors/secrets.js';
import type {
  GitHubConnectorConfig,
  GitLabConnectorConfig,
  LinearConnectorConfig,
  JiraConnectorConfig,
} from '@provon/connectors/types';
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

describe('GitHubRepositoryService', () => {
  it('loads repositories using the same connector token as issue tracking', async () => {
    const options = await adapterOptions(
      'github',
      { accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' },
      JSON.stringify({ access_token: 'github-token' }),
      async (url, init) => {
        expect(String(url)).toContain('https://api.github.com/user/repos?');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer github-token');
        return jsonResponse([
          {
            name: 'app',
            full_name: 'acme/app',
            clone_url: 'https://github.com/acme/app.git',
            default_branch: 'develop',
            private: true,
            owner: { login: 'acme' },
          },
        ]);
      },
    );
    const service = new GitHubRepositoryService(options);
    expect(await service.isConnected(projectId)).toBe(true);
    expect(await service.listRepositories(projectId)).toEqual([
      {
        owner: 'acme',
        repo: 'app',
        fullName: 'acme/app',
        cloneUrl: 'https://github.com/acme/app.git',
        defaultBranch: 'develop',
        private: true,
      },
    ]);
    await options.projectConnectorsStore.setEnabled({ projectId, kind: 'github', enabled: false });
    expect(await service.isConnected(projectId)).toBe(false);
    await expect(service.listRepositories(projectId)).rejects.toThrow('not connected');
  });
  it('surfaces API failure without returning fabricated repositories', async () => {
    const options = await adapterOptions(
      'github',
      { accountName: '', defaultOwner: '', defaultRepo: '' },
      'token',
      async () => jsonResponse({}, 401),
    );
    await expect(new GitHubRepositoryService(options).listRepositories(projectId)).rejects.toThrow(
      '(401)',
    );
  });
});
