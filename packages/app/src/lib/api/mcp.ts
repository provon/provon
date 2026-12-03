import type {
  CreateMcpAccessPolicyInput,
  CreateMcpServerCredentialInput,
  CreateMcpServerInput,
  ImportOpenApiResult,
  McpConnectionTestResult,
  McpProjectCatalog,
  McpServerCredentialRecord,
  SyncMcpCatalogResult,
  UpdateMcpServerInput,
} from '@provon/api/mcp';
import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
import type { McpGatewaySettings } from '@provon/mcp/gateway-settings';
import type { McpAccessPolicy } from '@provon/mcp/policies';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpPublishState, McpToolRecord } from '@provon/mcp/tools';
import { encodePath, type ApiClient } from './client';

/**
 * Browser/server client for the project-scoped MCP management view.
 *
 * All paths are addressed relative to the project root the `ApiClient` was
 * configured with (`/v1/projects/:projectId`), matching the primary routes in
 * `@provon/api/mcp`. Management request/response DTOs stay imported from the
 * single public source of truth (`@provon/api/mcp`); the persisted domain
 * records and enums they carry come straight from their owning `@provon/mcp/*`
 * subpaths, which this barrel deliberately does not re-export.
 */
const MCP_BASE = '/mcp';

interface ServersEnvelope {
  servers: McpServerRecord[];
}

interface ServerEnvelope {
  server: McpServerRecord;
}

export function listMcpServers(client: ApiClient): Promise<McpServerRecord[]> {
  return client.get<ServersEnvelope>(`${MCP_BASE}/servers`).then((envelope) => envelope.servers);
}

export function createMcpServer(
  client: ApiClient,
  input: CreateMcpServerInput,
): Promise<McpServerRecord> {
  return client
    .post<ServerEnvelope>(`${MCP_BASE}/servers`, input)
    .then((envelope) => envelope.server);
}

export function updateMcpServer(
  client: ApiClient,
  serverId: string,
  input: UpdateMcpServerInput,
): Promise<McpServerRecord> {
  return client
    .patch<ServerEnvelope>(`${MCP_BASE}/servers/${encodePath(serverId)}`, input)
    .then((envelope) => envelope.server);
}

export function deleteMcpServer(client: ApiClient, serverId: string): Promise<unknown> {
  return client.delete(`${MCP_BASE}/servers/${encodePath(serverId)}`);
}

// --- Gateway master switch --------------------------------------------------

interface GatewaySettingsEnvelope {
  settings: McpGatewaySettings;
}

/** Read the project-wide MCP tool gateway master switch (default on). */
export function getMcpGatewaySettings(client: ApiClient): Promise<McpGatewaySettings> {
  return client.get<GatewaySettingsEnvelope>(`${MCP_BASE}/settings`).then((e) => e.settings);
}

/** Pause the whole MCP tool gateway for the project (no tools advertised/callable). */
export function pauseMcpGateway(client: ApiClient): Promise<McpGatewaySettings> {
  return client.post<GatewaySettingsEnvelope>(`${MCP_BASE}/pause`).then((e) => e.settings);
}

/** Resume the MCP tool gateway after a pause. */
export function resumeMcpGateway(client: ApiClient): Promise<McpGatewaySettings> {
  return client.post<GatewaySettingsEnvelope>(`${MCP_BASE}/resume`).then((e) => e.settings);
}

export function testMcpServer(
  client: ApiClient,
  serverId: string,
): Promise<McpConnectionTestResult> {
  return client.post<McpConnectionTestResult>(`${MCP_BASE}/servers/${encodePath(serverId)}/test`);
}

export function syncMcpServerCatalog(
  client: ApiClient,
  serverId: string,
): Promise<SyncMcpCatalogResult> {
  return client.post<SyncMcpCatalogResult>(`${MCP_BASE}/servers/${encodePath(serverId)}/sync`);
}

// --- Tools ----------------------------------------------------------------

interface ToolEnvelope {
  tool: McpToolRecord;
}

/**
 * Project-wide catalog the Tools tab renders: code-defined hosted tools merged
 * with the project's persisted federation tools. The backend owns the
 * `availability` projection (publish state + upstream health) on each row; the
 * page renders it rather than re-deriving it.
 */
export function listProjectMcpTools(client: ApiClient): Promise<McpCatalogToolView[]> {
  return client.get<McpProjectCatalog>(`${MCP_BASE}/tools`).then((catalog) => catalog.tools);
}

export function listMcpTools(client: ApiClient, serverId: string): Promise<McpToolRecord[]> {
  return client
    .get<{ tools: McpToolRecord[] }>(`${MCP_BASE}/servers/${encodePath(serverId)}/tools`)
    .then((envelope) => envelope.tools);
}

export function updateMcpToolPublishState(
  client: ApiClient,
  serverId: string,
  toolId: string,
  publishState: McpPublishState,
): Promise<McpToolRecord> {
  return client
    .patch<ToolEnvelope>(
      `${MCP_BASE}/servers/${encodePath(serverId)}/tools/${encodePath(toolId)}`,
      {
        publishState,
      },
    )
    .then((envelope) => envelope.tool);
}

// --- OpenAPI import ---------------------------------------------------------

export interface ImportMcpOpenApiInput {
  displayName?: string;
  /** Public http(s) URL of an OpenAPI JSON/YAML file; fetched server-side. */
  specUrl?: string;
  /** Raw contents of an uploaded OpenAPI JSON/YAML file. */
  specText?: string;
}

export function importMcpOpenApi(
  client: ApiClient,
  input: ImportMcpOpenApiInput,
): Promise<ImportOpenApiResult> {
  return client.post<ImportOpenApiResult>(`${MCP_BASE}/openapi/import`, input);
}

// --- Credentials ------------------------------------------------------------

interface CredentialsEnvelope {
  credentials: McpServerCredentialRecord[];
}

interface CredentialEnvelope {
  credential: McpServerCredentialRecord;
}

export function listMcpCredentials(
  client: ApiClient,
  serverId: string,
): Promise<McpServerCredentialRecord[]> {
  return client
    .get<CredentialsEnvelope>(`${MCP_BASE}/servers/${encodePath(serverId)}/credentials`)
    .then((envelope) => envelope.credentials);
}

export function createMcpCredential(
  client: ApiClient,
  serverId: string,
  input: CreateMcpServerCredentialInput,
): Promise<McpServerCredentialRecord> {
  return client
    .post<CredentialEnvelope>(`${MCP_BASE}/servers/${encodePath(serverId)}/credentials`, input)
    .then((envelope) => envelope.credential);
}

export function deleteMcpCredential(
  client: ApiClient,
  serverId: string,
  credentialId: string,
): Promise<unknown> {
  return client.delete(
    `${MCP_BASE}/servers/${encodePath(serverId)}/credentials/${encodePath(credentialId)}`,
  );
}

/**
 * Isolation-test a stored credential against the upstream WITHOUT promoting it.
 * Used to verify a candidate before cutover; the result drives the credential row.
 */
export function testMcpCredential(
  client: ApiClient,
  serverId: string,
  credentialId: string,
): Promise<{ ok: boolean; classification: string; message: string | null }> {
  return client.post(
    `${MCP_BASE}/servers/${encodePath(serverId)}/credentials/${encodePath(credentialId)}/test`,
  );
}

/** Pause a credential: held, but never used on the outbound path. */
export function pauseMcpCredential(
  client: ApiClient,
  serverId: string,
  credentialId: string,
): Promise<unknown> {
  return client.post(
    `${MCP_BASE}/servers/${encodePath(serverId)}/credentials/${encodePath(credentialId)}/pause`,
  );
}

/** Resume a previously paused credential. */
export function resumeMcpCredential(
  client: ApiClient,
  serverId: string,
  credentialId: string,
): Promise<unknown> {
  return client.post(
    `${MCP_BASE}/servers/${encodePath(serverId)}/credentials/${encodePath(credentialId)}/resume`,
  );
}

/**
 * Atomically cut over an isolation-verified credential as the server's primary.
 * The store demotes the current primary and promotes this one in one batch.
 */
export function promoteMcpCredential(
  client: ApiClient,
  serverId: string,
  credentialId: string,
): Promise<McpServerCredentialRecord> {
  return client
    .post<CredentialEnvelope>(
      `${MCP_BASE}/servers/${encodePath(serverId)}/credentials/${encodePath(credentialId)}/promote`,
    )
    .then((envelope) => envelope.credential);
}

/**
 * Read-only upstream discovery: lists provisional tools without writing the
 * catalog or changing the server's stored connection status.
 */
export function discoverMcpServer(
  client: ApiClient,
  serverId: string,
): Promise<{
  reachable: boolean;
  classification: string;
  message: string | null;
  tools: Array<{ id: string; name: string }>;
}> {
  return client.post(`${MCP_BASE}/servers/${encodePath(serverId)}/discover`);
}

// --- Access policies ----------------------------------------------------------

interface PoliciesEnvelope {
  policies: McpAccessPolicy[];
}

interface PolicyEnvelope {
  policy: McpAccessPolicy;
}

export function listMcpPolicies(client: ApiClient): Promise<McpAccessPolicy[]> {
  return client.get<PoliciesEnvelope>(`${MCP_BASE}/policies`).then((envelope) => envelope.policies);
}

export function createMcpPolicy(
  client: ApiClient,
  input: CreateMcpAccessPolicyInput,
): Promise<McpAccessPolicy> {
  return client
    .post<PolicyEnvelope>(`${MCP_BASE}/policies`, input)
    .then((envelope) => envelope.policy);
}

export function deleteMcpPolicy(client: ApiClient, policyId: string): Promise<unknown> {
  return client.delete(`${MCP_BASE}/policies/${encodePath(policyId)}`);
}
