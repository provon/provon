import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type Client } from '@libsql/client';
import { ConnectorCredentialBroker } from './credentials.js';
import { decryptConnectorSecret, encryptConnectorSecret } from './secrets.js';
import type {
  GitHubConnectorConfig,
  GitLabConnectorConfig,
  JiraConnectorConfig,
  LinearConnectorConfig,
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

describe('ConnectorCredentialBroker', () => {
  it('rotates expired GitLab OAuth credentials with compare-and-swap persistence', async () => {
    const options = await adapterOptions(
      'gitlab',
      {
        instanceUrl: 'https://gitlab.com',
        accountName: 'Acme',
        defaultNamespace: 'acme',
        defaultProject: 'app',
      },
      JSON.stringify({
        access_token: 'expired-token',
        refresh_token: 'refresh-1',
        expires_at: 100,
      }),
      async (url) => {
        expect(String(url)).toBe('https://gitlab.com/oauth/token');
        return jsonResponse({
          access_token: 'fresh-token',
          refresh_token: 'refresh-2',
          expires_in: 7200,
        });
      },
      {
        GITLAB_INTEGRATION_CLIENT_ID: 'client-id',
        GITLAB_INTEGRATION_CLIENT_SECRET: 'client-secret',
      },
    );
    const broker = new ConnectorCredentialBroker({ ...options, clock: () => 1_000 });

    await expect(broker.load(projectId, 'gitlab')).resolves.toMatchObject({
      token: 'fresh-token',
    });
    const saved = await options.projectConnectorsStore.getCredential({
      projectId,
      kind: 'gitlab',
    });
    const decrypted = await decryptConnectorSecret({
      authSecret,
      projectId,
      kind: 'gitlab',
      encryptedSecret: saved!.encryptedSecret!,
    });
    expect(JSON.parse(decrypted)).toMatchObject({
      access_token: 'fresh-token',
      refresh_token: 'refresh-2',
    });
  });
});
