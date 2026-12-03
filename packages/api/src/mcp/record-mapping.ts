import type {
  McpAccessPolicyRecord,
  McpServerRecord as MetaMcpServerRecord,
  McpToolRecord as MetaMcpToolRecord,
} from '@provon/meta-store/mcp/records';
import type { McpAccessPolicy, McpAction, McpPrincipal } from '@provon/mcp/policies';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpToolRecord } from '@provon/mcp/tools';

/**
 * Record mapping between the persistence shape (which carries timestamps and
 * soft-delete bookkeeping) and the neutral domain records the HTTP management
 * routes and the runtime data plane exchange. One place so management and the ingress data
 * plane never drift apart.
 */

export function toDomainServer(record: MetaMcpServerRecord): McpServerRecord {
  return {
    id: record.id,
    organizationId: record.organizationId,
    projectId: record.projectId,
    displayName: record.displayName,
    sourceKind: record.sourceKind,
    baseUrl: record.baseUrl,
    openapiSpec: record.openapiSpec,
    enabled: record.enabled,
    connectionStatus: record.connectionStatus,
    authStatus: record.authStatus,
    lastPingAt: record.lastPingAt,
  } satisfies McpServerRecord;
}

export function toDomainTool(record: MetaMcpToolRecord): McpToolRecord {
  return {
    id: record.id,
    organizationId: record.organizationId,
    projectId: record.projectId,
    serverId: record.serverId,
    source: 'federation',
    normalizedToolName: record.normalizedToolName,
    title: record.title,
    description: record.description,
    inputSchema: record.inputSchema,
    publishState: record.publishState,
    catalogVersion: record.catalogVersion,
    lastSyncedAt: record.lastSyncedAt,
    // OpenAPI HTTP binding; null for MCP-native tools, whose domain field is optional.
    httpMethod: record.httpMethod ?? undefined,
    httpPath: record.httpPath ?? undefined,
  };
}

export function toDomainPolicy(record: McpAccessPolicyRecord): McpAccessPolicy {
  return {
    id: record.id,
    projectId: record.projectId,
    effect: record.effect,
    priority: record.priority,
    principal: { kind: record.principalKind, ref: record.principalRef } satisfies McpPrincipal,
    serverIds: record.serverIds,
    toolNames: record.toolNames,
    actions: record.actions as McpAction[],
    createdBy: record.createdBy,
  };
}
