import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGitHubRoutes } from './routes.js';
import { GitHubRepositoryService } from './repositories.js';
import type { SessionUser } from '@provon/tenancy/session-user';
import { ProjectConnectorAuthorizationService } from '../connectors/authorization-service.js';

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

const owner: SessionUser = {
  id: 'user-1',
  email: 'owner@example.com',
  canCreateOrganizations: true,
  organizations: [
    {
      id: 'org-1',
      slug: 'org-1',
      name: 'Org',
      kind: 'standard',
      role: 'OWNER',
      projects: [
        { id: projectId, slug: 'project-1', name: 'Project', role: 'OWNER', activatedAt: null },
      ],
    },
  ],
};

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

describe('createGitHubRoutes', () => {
  it('mounts repository and connection queries without owning connector management', async () => {
    const options = await adapterOptions(
      'github',
      { accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' },
      'token',
      async () => jsonResponse([]),
    );
    const app = createGitHubRoutes({
      sessionUserResolver: { resolve: async () => owner },
      github: new GitHubRepositoryService(options),
      connectorAuthorization: new ProjectConnectorAuthorizationService({
        projectConnectorsStore: options.projectConnectorsStore,
        credentialSecretKey: options.credentialSecretKey,
        env: {
          GITHUB_INTEGRATION_CLIENT_ID: 'client-id',
          GITHUB_INTEGRATION_CLIENT_SECRET: 'client-secret',
        },
        fetch: options.fetch,
      }),
    });
    const status = await app.request(`/v1/projects/${projectId}/integrations/github`);
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ configured: true, connected: true });
    const repositories = await app.request(
      `/v1/projects/${projectId}/integrations/github/repositories`,
    );
    expect(repositories.status).toBe(200);
    expect(await repositories.json()).toEqual({ repositories: [] });
    expect((await app.request(`/v1/projects/${projectId}/integrations`)).status).toBe(404);
  });
  it('rejects missing sessions and project access before repository queries', async () => {
    const options = await adapterOptions(
      'github',
      { accountName: '', defaultOwner: '', defaultRepo: '' },
      'token',
      vi.fn(),
    );
    const sessionUserResolver = {
      resolve: vi.fn<() => Promise<SessionUser | undefined>>(async () => undefined),
    };
    const github = new GitHubRepositoryService(options);
    const query = vi.spyOn(github, 'listRepositories');
    const app = createGitHubRoutes({
      sessionUserResolver,
      github,
      connectorAuthorization: new ProjectConnectorAuthorizationService({
        projectConnectorsStore: options.projectConnectorsStore,
        credentialSecretKey: options.credentialSecretKey,
        env: options.env,
        fetch: options.fetch,
      }),
    });
    expect(
      (await app.request(`/v1/projects/${projectId}/integrations/github/repositories`)).status,
    ).toBe(401);
    sessionUserResolver.resolve.mockResolvedValue({ ...owner, organizations: [] });
    expect(
      (await app.request(`/v1/projects/${projectId}/integrations/github/repositories`)).status,
    ).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
});
