import { encryptMcpCredential } from '@provon/mcp/credential-secrets';
import { metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';

import { fnv1a64BigInt } from 'fnv1a-64';

/**
 * Deterministic derived ids for demo seeds. Each id is a fixed four-letter
 * business prefix plus a 13-character base36 FNV-1a 64 digest from the
 * `fnv1a-64` package. The part list is JSON-encoded before hashing so part
 * boundaries stay unforgeable and the same input always reproduces the id.
 * This stays next to the responsible seed file rather than becoming a shared
 * seed toolkit or a wrapper exposed to production packages.
 */
function seedHashId(prefix: string, parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${prefix}${digest}`;
}
import type { AgentToolSnapshot } from '@provon/playground/playground';
import { TEST_ACCOUNT_ID, TEST_API_KEY_ID, type McpSeedResult } from './seed-data.js';

export const MCP_POLICY_VERSION = 3;
export const MCP_CATALOG_VERSION = 5;

/** Server key used when resolving a demo tool's owning server id. */
type DemoMcpServerKey = 'docs' | 'incidents';

interface DemoMcpToolDefinition {
  /** Stable derived-id component. */
  idKey: string;
  serverKey: DemoMcpServerKey;
  normalizedToolName: string;
  title: string;
  description: string;
  inputSchemaJson: Record<string, unknown>;
  httpMethod: string | null;
  httpPath: string | null;
  publishState: 'published' | 'draft';
  createdAtOffset: number;
  updatedAtOffset: number;
}

/**
 * The single source of truth for the demo's federated tool catalog. The MCP
 * seed builds catalog rows from it, and the Playground seed builds execution
 * tool snapshots from it, so catalog rows and historical run snapshots never
 * drift apart.
 */
const DEMO_MCP_TOOL_DEFINITIONS: readonly DemoMcpToolDefinition[] = [
  {
    idKey: 'search-docs',
    serverKey: 'docs',
    normalizedToolName: 'search_provon_docs',
    title: 'Search Provon documentation',
    description: 'Search product and self-hosting documentation with source references.',
    inputSchemaJson: objectSchema({ query: { type: 'string', minLength: 1 } }, ['query']),
    httpMethod: null,
    httpPath: null,
    publishState: 'published',
    createdAtOffset: 3,
    updatedAtOffset: 3,
  },
  {
    idKey: 'list-incidents',
    serverKey: 'incidents',
    normalizedToolName: 'list_incidents',
    title: 'List incidents',
    description: 'List recent incidents from the demo operations API.',
    inputSchemaJson: objectSchema({ status: { type: 'string', enum: ['open', 'resolved'] } }),
    httpMethod: 'GET',
    httpPath: '/v1/incidents',
    publishState: 'published',
    createdAtOffset: 5,
    updatedAtOffset: 5,
  },
  {
    idKey: 'create-incident',
    serverKey: 'incidents',
    normalizedToolName: 'create_incident',
    title: 'Create incident',
    description: 'Draft-only write operation kept hidden from discovery in the demo workspace.',
    inputSchemaJson: objectSchema({ title: { type: 'string', minLength: 1 } }, ['title']),
    httpMethod: 'POST',
    httpPath: '/v1/incidents',
    publishState: 'draft',
    createdAtOffset: 6,
    updatedAtOffset: 6,
  },
];

/**
 * Execution-time snapshots of the federated tools a demo project owner can
 * invoke (published tools only; draft tools are never callable).
 */
export function demoPublishedMcpToolSnapshots(): AgentToolSnapshot[] {
  return DEMO_MCP_TOOL_DEFINITIONS.filter(
    (definition) => definition.publishState === 'published',
  ).map((definition) => ({
    name: definition.normalizedToolName,
    title: definition.title,
    description: definition.description,
    input_schema: structuredClone(definition.inputSchemaJson),
    catalog_version: MCP_CATALOG_VERSION,
  }));
}

export async function seedMcpData(
  db: MetaDb,
  organizationId: string,
  projectId: string,
  anchorMs: number,
  credentialSecretKey: string,
): Promise<McpSeedResult> {
  const ids = mcpSeedIds(projectId);
  const createdAt = anchorMs;
  const updatedAt = anchorMs + 60_000;

  const servers: Array<typeof metaSchema.mcpServers.$inferInsert> = [
    {
      id: ids.docsServer,
      orgId: organizationId,
      projectId,
      displayName: 'Provon Documentation',
      sourceKind: 'mcp',
      baseUrl: 'https://mcp.demo.provon.dev/docs',
      openapiSpecJson: null,
      enabled: true,
      connectionStatus: 'reachable',
      authStatus: 'not_required',
      lastPingAt: updatedAt,
      createdAt,
      updatedAt,
      deletedAt: null,
    },
    {
      id: ids.incidentServer,
      orgId: organizationId,
      projectId,
      displayName: 'Incident Operations API',
      sourceKind: 'openapi',
      baseUrl: 'https://ops.provon.dev',
      openapiSpecJson: incidentOpenApiSpec(),
      enabled: true,
      connectionStatus: 'reachable',
      authStatus: 'active',
      lastPingAt: updatedAt,
      createdAt: createdAt + 1,
      updatedAt: updatedAt + 1,
      deletedAt: null,
    },
  ];

  const encryptedSecret = await encryptMcpCredential({
    authSecret: credentialSecretKey,
    projectId,
    credentialId: ids.incidentCredential,
    secret: JSON.stringify({ token: 'provon-demo-incident-token' }),
  });
  const credentials: Array<typeof metaSchema.mcpServerCredentials.$inferInsert> = [
    {
      id: ids.incidentCredential,
      orgId: organizationId,
      projectId,
      serverId: ids.incidentServer,
      label: 'Demo bearer token',
      encryptedSecret,
      kind: 'static_secret',
      authMethod: 'authorization_bearer',
      role: 'primary',
      enabled: true,
      secretVersion: 1,
      lastVerifiedAt: updatedAt,
      createdAt: createdAt + 2,
      updatedAt: updatedAt + 2,
      deletedAt: null,
    },
  ];

  const credentialAuditEvents: Array<typeof metaSchema.mcpCredentialAuditEvents.$inferInsert> = [
    {
      id: ids.credentialCreatedAudit,
      orgId: organizationId,
      projectId,
      serverId: ids.incidentServer,
      credentialId: ids.incidentCredential,
      actorKind: 'user',
      actorRef: TEST_ACCOUNT_ID,
      action: 'credential_created',
      outcome: 'succeeded',
      createdAt: createdAt + 2,
    },
    {
      id: ids.credentialTestedAudit,
      orgId: organizationId,
      projectId,
      serverId: ids.incidentServer,
      credentialId: ids.incidentCredential,
      actorKind: 'user',
      actorRef: TEST_ACCOUNT_ID,
      action: 'credential_tested',
      outcome: 'succeeded',
      createdAt: updatedAt,
    },
    {
      id: ids.credentialPromotedAudit,
      orgId: organizationId,
      projectId,
      serverId: ids.incidentServer,
      credentialId: ids.incidentCredential,
      actorKind: 'user',
      actorRef: TEST_ACCOUNT_ID,
      action: 'credential_promoted',
      outcome: 'succeeded',
      createdAt: updatedAt + 1,
    },
  ];

  const serverIdByKey: Record<DemoMcpServerKey, string> = {
    docs: ids.docsServer,
    incidents: ids.incidentServer,
  };

  const tools: Array<typeof metaSchema.mcpTools.$inferInsert> = DEMO_MCP_TOOL_DEFINITIONS.map(
    (definition) => ({
      id: seedHashId('mcto', [projectId, definition.idKey]),
      orgId: organizationId,
      projectId,
      serverId: serverIdByKey[definition.serverKey],
      normalizedToolName: definition.normalizedToolName,
      title: definition.title,
      description: definition.description,
      inputSchemaJson: definition.inputSchemaJson,
      httpMethod: definition.httpMethod,
      httpPath: definition.httpPath,
      publishState: definition.publishState,
      catalogVersion: MCP_CATALOG_VERSION,
      lastSyncedAt: updatedAt,
      createdAt: createdAt + definition.createdAtOffset,
      updatedAt: updatedAt + definition.updatedAtOffset,
      deletedAt: null,
    }),
  );

  const policies: Array<typeof metaSchema.mcpAccessPolicies.$inferInsert> = [
    {
      id: ids.ownerPolicy,
      orgId: organizationId,
      projectId,
      effect: 'allow',
      priority: 100,
      principalKind: 'user',
      principalRef: TEST_ACCOUNT_ID,
      scopeServerIdsJson: null,
      scopeToolNamesJson: null,
      actionsJson: ['read', 'invoke'],
      createdBy: TEST_ACCOUNT_ID,
      createdAt: createdAt + 7,
      updatedAt: updatedAt + 7,
      deletedAt: null,
    },
    {
      id: ids.apiKeyAllowPolicy,
      orgId: organizationId,
      projectId,
      effect: 'allow',
      priority: 100,
      principalKind: 'api_key',
      principalRef: TEST_API_KEY_ID,
      scopeServerIdsJson: [ids.docsServer, ids.incidentServer],
      scopeToolNamesJson: ['search_provon_docs', 'list_incidents'],
      actionsJson: ['read', 'invoke'],
      createdBy: TEST_ACCOUNT_ID,
      createdAt: createdAt + 8,
      updatedAt: updatedAt + 8,
      deletedAt: null,
    },
    {
      id: ids.apiKeyDenyWritePolicy,
      orgId: organizationId,
      projectId,
      effect: 'deny',
      priority: 200,
      principalKind: 'api_key',
      principalRef: TEST_API_KEY_ID,
      scopeServerIdsJson: [ids.incidentServer],
      scopeToolNamesJson: ['create_incident'],
      actionsJson: ['invoke'],
      createdBy: TEST_ACCOUNT_ID,
      createdAt: createdAt + 9,
      updatedAt: updatedAt + 9,
      deletedAt: null,
    },
  ];

  await db.insert(metaSchema.mcpServers).values(servers);
  await db.insert(metaSchema.mcpServerCredentials).values(credentials);
  await db.insert(metaSchema.mcpCredentialAuditEvents).values(credentialAuditEvents);
  await db.insert(metaSchema.mcpTools).values(tools);
  await db.insert(metaSchema.mcpAccessPolicies).values(policies);
  await db.insert(metaSchema.mcpRevisions).values({
    projectId,
    orgId: organizationId,
    policyVersion: MCP_POLICY_VERSION,
    catalogVersion: MCP_CATALOG_VERSION,
    updatedAt: updatedAt + 9,
  });

  return {
    servers: servers.length,
    credentials: credentials.length,
    credentialAuditEvents: credentialAuditEvents.length,
    tools: tools.length,
    publishedTools: tools.filter((tool) => tool.publishState === 'published').length,
    policies: policies.length,
  };
}

export function mcpSeedIds(projectId: string) {
  return {
    docsServer: seedHashId('mcsr', [projectId, 'docs']),
    incidentServer: seedHashId('mcsr', [projectId, 'incidents']),
    incidentCredential: seedHashId('mccr', [projectId, 'incidents']),
    credentialCreatedAudit: seedHashId('mcca', [projectId, 'incidents', 'created']),
    credentialTestedAudit: seedHashId('mcca', [projectId, 'incidents', 'tested']),
    credentialPromotedAudit: seedHashId('mcca', [projectId, 'incidents', 'promoted']),
    ownerPolicy: seedHashId('mcpl', [projectId, 'owner']),
    apiKeyAllowPolicy: seedHashId('mcpl', [projectId, 'api-key-allow']),
    apiKeyDenyWritePolicy: seedHashId('mcpl', [projectId, 'api-key-deny-write']),
  };
}

function objectSchema(
  properties: Record<string, Record<string, unknown>>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    type: 'object',
    properties,
    additionalProperties: false,
    ...(required.length > 0 ? { required } : {}),
  };
}

function incidentOpenApiSpec(): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: { title: 'Provon Incident Operations', version: '1.0.0' },
    servers: [{ url: 'https://ops.provon.dev' }],
    paths: {
      '/v1/incidents': {
        get: { operationId: 'listIncidents', summary: 'List incidents' },
        post: { operationId: 'createIncident', summary: 'Create an incident' },
      },
    },
  };
}
