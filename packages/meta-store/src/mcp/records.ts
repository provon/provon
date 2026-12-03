import type {
  McpCredentialAuditAction,
  McpCredentialAuditActorKind,
  McpCredentialAuditOutcome,
  McpCredentialAuthMethod,
  McpCredentialRole,
  McpPolicyAction,
  McpPolicyEffect,
  McpPrincipalKind,
  McpPublishState,
  McpServerConnectionStatus,
  McpServerCredentialKind,
  McpServerSourceKind,
  McpAuthStatus,
} from '../schema/mcp.js';
import {
  mcpAccessPolicies,
  mcpCredentialAuditEvents,
  mcpRevisions,
  mcpServerCredentials,
  mcpServers,
  mcpTools,
} from '../schema/mcp.js';

export interface McpServerRecord {
  id: string;
  organizationId: string;
  projectId: string;
  displayName: string;
  sourceKind: McpServerSourceKind;
  baseUrl: string | null;
  openapiSpec: Record<string, unknown> | null;
  enabled: boolean;
  connectionStatus: McpServerConnectionStatus;
  authStatus: McpAuthStatus;
  lastPingAt: number | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface McpServerCredentialRecord {
  id: string;
  organizationId: string;
  projectId: string;
  serverId: string;
  label: string | null;
  kind: McpServerCredentialKind;
  authMethod: McpCredentialAuthMethod;
  role: McpCredentialRole;
  encryptedSecret: string;
  enabled: boolean;
  secretVersion: number;
  lastVerifiedAt: number | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface McpServerCredentialView {
  id: string;
  organizationId: string;
  projectId: string;
  serverId: string;
  label: string | null;
  kind: McpServerCredentialKind;
  authMethod: McpCredentialAuthMethod;
  role: McpCredentialRole;
  enabled: boolean;
  secretVersion: number;
  lastVerifiedAt: number | null;
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface McpToolRecord {
  id: string;
  organizationId: string;
  projectId: string;
  serverId: string;
  normalizedToolName: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  httpMethod: string | null;
  httpPath: string | null;
  publishState: McpPublishState;
  catalogVersion: number;
  lastSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface McpAccessPolicyRecord {
  id: string;
  organizationId: string;
  projectId: string;
  effect: McpPolicyEffect;
  priority: number;
  principalKind: McpPrincipalKind;
  principalRef: string;
  serverIds: string[] | null;
  toolNames: string[] | null;
  actions: McpPolicyAction[];
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface McpRevisionsRecord {
  projectId: string;
  organizationId: string;
  policyVersion: number;
  catalogVersion: number;
  updatedAt: number;
}

export interface McpCredentialAuditEventRecord {
  id: string;
  organizationId: string;
  projectId: string;
  serverId: string;
  credentialId: string | null;
  actorKind: McpCredentialAuditActorKind;
  actorRef: string;
  action: McpCredentialAuditAction;
  outcome: McpCredentialAuditOutcome;
  createdAt: number;
}

export function mapMcpServer(row: typeof mcpServers.$inferSelect): McpServerRecord {
  return {
    id: row.id,
    organizationId: row.orgId,
    projectId: row.projectId,
    displayName: row.displayName,
    sourceKind: row.sourceKind,
    baseUrl: row.baseUrl,
    openapiSpec: row.openapiSpecJson ?? null,
    enabled: row.enabled,
    connectionStatus: row.connectionStatus,
    authStatus: row.authStatus,
    lastPingAt: row.lastPingAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function mapMcpServerCredential(
  row: typeof mcpServerCredentials.$inferSelect,
): McpServerCredentialRecord {
  return {
    id: row.id,
    organizationId: row.orgId,
    projectId: row.projectId,
    serverId: row.serverId,
    label: row.label,
    kind: row.kind,
    authMethod: row.authMethod,
    role: row.role,
    encryptedSecret: row.encryptedSecret,
    enabled: row.enabled,
    secretVersion: row.secretVersion,
    lastVerifiedAt: row.lastVerifiedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function toMcpServerCredentialView(
  record: McpServerCredentialRecord,
): McpServerCredentialView {
  const { encryptedSecret, ...rest } = record;
  return { ...rest, hasSecret: encryptedSecret.trim().length > 0 };
}

export function mapMcpTool(row: typeof mcpTools.$inferSelect): McpToolRecord {
  return {
    id: row.id,
    organizationId: row.orgId,
    projectId: row.projectId,
    serverId: row.serverId,
    normalizedToolName: row.normalizedToolName,
    title: row.title,
    description: row.description,
    inputSchema: row.inputSchemaJson,
    httpMethod: row.httpMethod,
    httpPath: row.httpPath,
    publishState: row.publishState,
    catalogVersion: row.catalogVersion,
    lastSyncedAt: row.lastSyncedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function mapMcpAccessPolicy(
  row: typeof mcpAccessPolicies.$inferSelect,
): McpAccessPolicyRecord {
  return {
    id: row.id,
    organizationId: row.orgId,
    projectId: row.projectId,
    effect: row.effect,
    priority: row.priority,
    principalKind: row.principalKind,
    principalRef: row.principalRef,
    serverIds: row.scopeServerIdsJson ?? null,
    toolNames: row.scopeToolNamesJson ?? null,
    actions: row.actionsJson,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function mapMcpRevisions(row: typeof mcpRevisions.$inferSelect): McpRevisionsRecord {
  return {
    projectId: row.projectId,
    organizationId: row.orgId,
    policyVersion: row.policyVersion,
    catalogVersion: row.catalogVersion,
    updatedAt: row.updatedAt,
  };
}

export function mapMcpCredentialAuditEvent(
  row: typeof mcpCredentialAuditEvents.$inferSelect,
): McpCredentialAuditEventRecord {
  return {
    id: row.id,
    organizationId: row.orgId,
    projectId: row.projectId,
    serverId: row.serverId,
    credentialId: row.credentialId,
    actorKind: row.actorKind,
    actorRef: row.actorRef,
    action: row.action,
    outcome: row.outcome,
    createdAt: row.createdAt,
  };
}
