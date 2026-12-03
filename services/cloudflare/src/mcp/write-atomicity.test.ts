import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMcpStores, type McpStores } from '@provon/api/mcp/mcp-stores';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';

const TEST_ORG_ID = 'org_mcp_test';
const TEST_PROJECT_ID = 'project_mcp_test';
const TEST_CREDENTIAL_SECRET = 'mcp-test-secret';

/** Stores only: this suite never starts the ingress app, pool, or runtime DO. */
function buildStores(): McpStores {
  const db = createWorkerMetaDb(env);
  return createMcpStores({ metaDb: db, credentialSecretKey: TEST_CREDENTIAL_SECRET });
}

async function seedTenant(): Promise<void> {
  await env.PROVON_META_DB.prepare(
    `INSERT OR IGNORE INTO organizations (id, slug, name, kind, created_at, updated_at)
     VALUES (?, ?, ?, 'standard', 0, 0)`,
  )
    .bind(TEST_ORG_ID, 'org-mcp-test', 'MCP Test Org')
    .run();
  await env.PROVON_META_DB.prepare(
    `INSERT OR IGNORE INTO projects (id, org_id, slug, name, description, raw_payload_retention_days, archive_enabled, created_at, updated_at)
     VALUES (?, ?, ?, 'MCP Test Project', '', 30, 1, 0, 0)`,
  )
    .bind(TEST_PROJECT_ID, TEST_ORG_ID, 'project-mcp-test')
    .run();
}

async function resetMcpTables(): Promise<void> {
  for (const table of [
    'mcp_access_policies',
    'mcp_tools',
    'mcp_server_credentials',
    'mcp_servers',
    'mcp_revisions',
    'project_mcp_gateway_settings',
  ]) {
    await env.PROVON_META_DB.prepare(`DELETE FROM ${table}`).run();
  }
}

/**
 * D1 atomicity guarantees for the MCP meta-store writes.
 *
 * The stores pair each domain write with its version-counter bump via
 * `db.batch()`. On D1 (the Worker runtime) `batch()` runs all statements in one
 * atomic unit; this suite proves, against the real workerd D1 binding, that:
 *  - a policy create / delete always leaves the policy row and the policy-version
 *    counter consistent (no partial write, no counter drift);
 *  - a catalog publish always leaves the tool row and the catalog counter
 *    consistent, even under concurrent writers;
 */
describe('MCP D1 write atomicity (workerd D1)', () => {
  let stores: McpStores;

  beforeEach(async () => {
    stores = buildStores();
    await seedTenant();
    await resetMcpTables();
  });

  afterEach(async () => {
    await resetMcpTables();
  });

  it('policy create bumps policy version atomically (no counter drift)', async () => {
    const before = await stores.policyStore.getPolicyVersion(TEST_PROJECT_ID);
    await stores.policyStore.createPolicy({
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      effect: 'allow',
      principalKind: 'api_key',
      principalRef: 'key_atomic',
      actions: ['read', 'invoke'],
    });
    const after = await stores.policyStore.getPolicyVersion(TEST_PROJECT_ID);
    expect(after).toBe(before + 1);

    const policies = await stores.policyStore.listPolicies({
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      principalRef: 'key_atomic',
    });
    expect(policies).toHaveLength(1);
  });

  it('policy delete pairs a soft-delete with a version bump atomically', async () => {
    const created = await stores.policyStore.createPolicy({
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      effect: 'allow',
      principalKind: 'api_key',
      principalRef: 'key_del',
      actions: ['read'],
    });
    const before = await stores.policyStore.getPolicyVersion(TEST_PROJECT_ID);
    await stores.policyStore.deletePolicy({
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      policyId: created.id,
    });
    const after = await stores.policyStore.getPolicyVersion(TEST_PROJECT_ID);
    expect(after).toBe(before + 1);
    const listed = await stores.policyStore.listPolicies({
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
    });
    expect(listed).toHaveLength(0);
  });

  async function createFederationServer() {
    return stores.serverStore.createServer({
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      displayName: 'Atomicity upstream',
      sourceKind: 'mcp',
    });
  }

  it('catalog publish bumps catalog version atomically', async () => {
    const server = await createFederationServer();
    const before = await stores.catalogStore.getCatalogVersion(TEST_PROJECT_ID);
    const tool = await stores.catalogStore.upsertTool({
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      serverId: server.id,
      normalizedToolName: 'atomic_tool',
      title: 'atomic_tool',
      publishState: 'published',
    });
    const after = await stores.catalogStore.getCatalogVersion(TEST_PROJECT_ID);
    expect(after).toBe(before + 1);
    // The materialized row snapshots the post-bump counter.
    expect(tool.catalogVersion).toBe(after);
  });

  it('concurrent catalog publishes never leave a partial write', async () => {
    const server = await createFederationServer();
    const start = await stores.catalogStore.getCatalogVersion(TEST_PROJECT_ID);
    const N = 8;
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        stores.catalogStore.upsertTool({
          organizationId: TEST_ORG_ID,
          projectId: TEST_PROJECT_ID,
          serverId: server.id,
          normalizedToolName: `concurrent_tool_${i}`,
          title: `concurrent_tool_${i}`,
          publishState: 'published',
        }),
      ),
    );
    const end = await stores.catalogStore.getCatalogVersion(TEST_PROJECT_ID);
    expect(end).toBe(start + N);
    const tools = await stores.catalogStore.listTools({
      organizationId: TEST_ORG_ID,
      projectId: TEST_PROJECT_ID,
      publishState: 'published',
    });
    expect(tools).toHaveLength(N);
  });
});
