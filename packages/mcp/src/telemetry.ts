/**
 * Outbound telemetry attribute names for MCP spans.
 *
 * Only bounded, non-PII attributes are emitted: method, tool name, server id,
 * principal kind, source kind, outcome, and the raw RPC status code. Tool
 * arguments, content bodies, and upstream URLs MUST NEVER be placed on spans.
 */

import type { JsonObject } from '@provon/telemetry-schema/json';
import type { McpPrincipalKind } from './policies.js';
import type { McpServerSourceKind } from './servers.js';
import type { McpOutcomeCategory } from './jsonrpc.js';

export const MCP_SPAN_ATTRS = {
  METHOD: 'mcp.method',
  TOOL_NAME: 'mcp.tool.name',
  SERVER_ID: 'mcp.server.id',
  SOURCE_KIND: 'mcp.server.sourceKind',
  RPC_STATUS_CODE: 'mcp.rpcResponseStatusCode',
  PRINCIPAL_KIND: 'mcp.principal.kind',
  PRINCIPAL_REF: 'mcp.principal.ref',
  PROJECT_ID: 'mcp.project.id',
  POLICY_VERSION: 'mcp.policy.version',
  CATALOG_VERSION: 'mcp.catalog.version',
  OUTCOME: 'mcp.outcome',
} as const;

export interface McpTelemetryInput {
  method: string;
  toolName?: string;
  /** `null` for hosted tools; omit when not applicable. */
  serverId?: string | null;
  rpcStatusCode?: number;
  principalKind: McpPrincipalKind;
  /** Opaque principal identifier (user id / api key id / service account). */
  principalRef?: string;
  projectId?: string;
  policyVersion?: number;
  catalogVersion?: number;
  sourceKind?: McpServerSourceKind;
  outcome: McpOutcomeCategory;
}

/**
 * Build the bounded span attribute record. Only present, non-empty fields are
 * emitted; arrays and nested objects are intentionally excluded. Tool arguments,
 * content bodies, and secrets are never placed on spans.
 */
export function buildMcpSpanAttributes(input: McpTelemetryInput): JsonObject {
  const attributes: Record<string, string | number> = {
    [MCP_SPAN_ATTRS.METHOD]: input.method,
    [MCP_SPAN_ATTRS.PRINCIPAL_KIND]: input.principalKind,
    [MCP_SPAN_ATTRS.OUTCOME]: input.outcome,
  };

  if (input.toolName && input.toolName.length > 0) {
    attributes[MCP_SPAN_ATTRS.TOOL_NAME] = input.toolName;
  }
  if (input.serverId !== undefined && input.serverId !== null && input.serverId.length > 0) {
    attributes[MCP_SPAN_ATTRS.SERVER_ID] = input.serverId;
  }
  if (input.sourceKind !== undefined) {
    attributes[MCP_SPAN_ATTRS.SOURCE_KIND] = input.sourceKind;
  }
  if (typeof input.rpcStatusCode === 'number') {
    attributes[MCP_SPAN_ATTRS.RPC_STATUS_CODE] = input.rpcStatusCode;
  }
  if (input.principalRef && input.principalRef.length > 0) {
    attributes[MCP_SPAN_ATTRS.PRINCIPAL_REF] = input.principalRef;
  }
  if (input.projectId && input.projectId.length > 0) {
    attributes[MCP_SPAN_ATTRS.PROJECT_ID] = input.projectId;
  }
  if (typeof input.policyVersion === 'number') {
    attributes[MCP_SPAN_ATTRS.POLICY_VERSION] = input.policyVersion;
  }
  if (typeof input.catalogVersion === 'number') {
    attributes[MCP_SPAN_ATTRS.CATALOG_VERSION] = input.catalogVersion;
  }

  return attributes;
}
