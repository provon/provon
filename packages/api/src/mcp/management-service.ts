/**
 * Project-scoped MCP management routes: the request/response DTOs the routes
 * need and the service façade the routes call into.
 *
 * The domain records, enums, and adjudication live in `@provon/mcp`; this file
 * adds only the **request/response façades** the management routes need. It owns
 * no SQL, no connection pool, no adjudication — those are injected by the
 * Node/meta-store composition.
 *
 * Secrets are never returned to this layer.
 */

import type { McpAccessPolicy, McpAction, McpEffect, McpPrincipal } from '@provon/mcp/policies';
import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
import type { McpGatewaySettings } from '@provon/mcp/gateway-settings';
import type { McpServerConnectionStatus, McpServerRecord } from '@provon/mcp/servers';
import type { McpPublishState, McpToolRecord } from '@provon/mcp/tools';
import type {
  McpCredentialAuthMethod,
  McpCredentialRole,
  McpServerCredentialKind,
} from '@provon/mcp/credentials';
import type { McpDiscoveryClassification } from './discovery.js';

export interface CreateMcpServerInput {
  displayName: string;
  sourceKind: 'mcp' | 'openapi';
  baseUrl: string | null;
  openapiSpec: Record<string, unknown> | null;
  enabled: boolean;
}

export interface UpdateMcpServerInput {
  displayName?: string;
  baseUrl?: string | null;
  openapiSpec?: Record<string, unknown> | null;
  enabled?: boolean;
}

export interface McpConnectionTestResult {
  ok: boolean;
  connectionStatus: McpServerConnectionStatus;
  message: string | null;
  toolCount: number | null;
}

/**
 * Read-only discovery result. Carries provisional (draft) tools that are NOT
 * persisted: the catalog changes only when the caller explicitly syncs/publishes.
 */
export interface McpServerDiscoveryResult {
  reachable: boolean;
  classification: McpDiscoveryClassification;
  message: string | null;
  tools: McpToolRecord[];
}

export interface SyncMcpCatalogResult {
  catalogVersion: number;
  tools: McpToolRecord[];
  /** Tools present locally but no longer exposed upstream; archived on sync. */
  archivedTools: McpToolRecord[];
}

/**
 * Projection of a sealed credential back to the management UI. Secrets never
 * appear here — only the auth method, role, and lifecycle state.
 */
export interface McpServerCredentialRecord {
  id: string;
  serverId: string;
  label: string;
  kind: McpServerCredentialKind;
  /** Finite whitelist; the outbound header is derived from this value. */
  authMethod: McpCredentialAuthMethod;
  /** `primary` is the active outbound identity; `backup` is held for cutover. */
  role: McpCredentialRole;
  /** Paused credentials are held but never used on the outbound path. */
  enabled: boolean;
  lastVerifiedAt: number | null;
  createdAt: number;
}

export interface CreateMcpServerCredentialInput {
  label: string;
  /** Plaintext secret from the request body; the store seals it at rest. */
  secret: string;
  /** Finite whitelist: `authorization_bearer` or `x_api_key`. */
  authMethod: McpCredentialAuthMethod;
  /** New credentials are backups until their own isolation verification promotes them. */
  role?: McpCredentialRole;
  enabled?: boolean;
}

/** Result of isolating a credential candidate against the upstream before cutover. */
export interface McpCredentialTestResult {
  ok: boolean;
  classification: McpDiscoveryClassification;
  message: string | null;
}

/**
 * Who triggered a credential lifecycle transition, recorded in the append-only
 * audit trail. Carries no secret or request body — only who acted.
 */
export interface McpCredentialAuditActor {
  kind: 'user' | 'api_key' | 'system';
  ref: string;
}

/**
 * Import source for an OpenAPI spec. Exactly one of `specUrl` (a public http(s)
 * link to a JSON/YAML file, fetched server-side with SSRF guards) or
 * `specText` (the raw contents of an uploaded JSON/YAML file) is required.
 * `displayName` is optional: the spec's `info.title` is used when omitted.
 */
export interface ImportOpenApiInput {
  displayName?: string;
  specUrl?: string;
  specText?: string;
}

export interface ImportOpenApiResult {
  server: McpServerRecord;
  tools: McpToolRecord[];
}

/**
 * The project-level tool catalog the Workbench renders: code-defined hosted
 * tools merged with the project's persisted federation tools, plus the catalog
 * revision the page should pin against.
 */
export interface McpProjectCatalog {
  tools: McpCatalogToolView[];
  catalogVersion: number;
}

export interface CreateMcpAccessPolicyInput {
  effect: McpEffect;
  priority: number;
  principal: McpPrincipal;
  serverIds: string[] | null;
  toolNames: string[] | null;
  actions: McpAction[];
}

/**
 * Project-scoped MCP management façade. Every method is constrained to a
 * `projectId`; the route layer never addresses a server/tool/policy except
 * through its owning project, so there is no global management route.
 */
export interface McpManagementService {
  /**
   * Read the project-wide MCP tool gateway master switch. Returns the
   * default-on projection when the project has never toggled it.
   */
  getGatewaySettings(projectId: string): Promise<McpGatewaySettings>;
  /** Pause (false) or resume (true) the whole MCP tool gateway for the project. */
  setGatewayEnabled(projectId: string, enabled: boolean): Promise<McpGatewaySettings>;
  listServers(projectId: string): Promise<McpServerRecord[]>;
  listTools(projectId: string, serverId: string): Promise<McpToolRecord[]>;
  /**
   * Read-only project-wide tool catalog for the Workbench: code-defined hosted
   * tools merged with the project's persisted federation tools.
   */
  listProjectCatalogTools(projectId: string): Promise<McpProjectCatalog>;
  createServer(projectId: string, input: CreateMcpServerInput): Promise<McpServerRecord>;
  updateServer(
    projectId: string,
    serverId: string,
    input: UpdateMcpServerInput,
  ): Promise<McpServerRecord | null>;
  deleteServer(projectId: string, serverId: string): Promise<boolean>;
  testServer(projectId: string, serverId: string): Promise<McpConnectionTestResult>;
  /**
   * Read-only upstream discovery: lists the server's tools without writing the
   * catalog, publishing, or mutating the server's stored status. The returned
   * tools are provisional; they become catalog entries only after an explicit
   * {@link McpManagementService.syncServerCatalog} / publish.
   */
  discoverServer(projectId: string, serverId: string): Promise<McpServerDiscoveryResult>;
  syncServerCatalog(projectId: string, serverId: string): Promise<SyncMcpCatalogResult>;
  updateToolPublishState(
    projectId: string,
    serverId: string,
    toolId: string,
    publishState: McpPublishState,
  ): Promise<McpToolRecord | null>;
  importOpenApi(projectId: string, input: ImportOpenApiInput): Promise<ImportOpenApiResult>;

  listCredentials(projectId: string, serverId: string): Promise<McpServerCredentialRecord[]>;
  createCredential(
    projectId: string,
    serverId: string,
    input: CreateMcpServerCredentialInput,
    actor: McpCredentialAuditActor,
  ): Promise<McpServerCredentialRecord>;
  /**
   * Isolation-test a stored credential against the upstream WITHOUT making it
   * the active primary. Used to verify a candidate before an atomic cutover.
   */
  testCredential(
    projectId: string,
    serverId: string,
    credentialId: string,
    actor: McpCredentialAuditActor,
  ): Promise<McpCredentialTestResult>;
  pauseCredential(
    projectId: string,
    serverId: string,
    credentialId: string,
    actor: McpCredentialAuditActor,
  ): Promise<boolean>;
  resumeCredential(
    projectId: string,
    serverId: string,
    credentialId: string,
    actor: McpCredentialAuditActor,
  ): Promise<boolean>;
  /** Revoke (soft-delete) a credential. */
  revokeCredential(
    projectId: string,
    serverId: string,
    credentialId: string,
    actor: McpCredentialAuditActor,
  ): Promise<boolean>;
  /**
   * Atomically cut over to an already isolation-verified credential as the
   * server's primary. The store performs the demote+promote in one batch.
   */
  promoteCredentialAsPrimary(
    projectId: string,
    serverId: string,
    credentialId: string,
    actor: McpCredentialAuditActor,
  ): Promise<McpServerCredentialRecord | null>;

  listPolicies(projectId: string): Promise<McpAccessPolicy[]>;
  createPolicy(
    projectId: string,
    input: CreateMcpAccessPolicyInput,
    createdBy: string | null,
  ): Promise<McpAccessPolicy>;
  deletePolicy(projectId: string, policyId: string): Promise<boolean>;
}
