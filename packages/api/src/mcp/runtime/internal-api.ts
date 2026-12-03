import type { McpCallToolOutput, McpUpstreamCredential } from '@provon/mcp/connection-pool';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpToolRecord } from '@provon/mcp/tools';
import type { McpToolCaller } from '../tool-gateway.js';

/**
 * Internal RPC surface consumed by the API Worker over a service binding.
 *
 * The MCP Worker owns the complete tool gateway (catalog adjudication,
 * outbound Federation pool, hosted tools, session/rate-limit Durable Object).
 * The API Worker needs two pieces of it:
 *  - the gateway itself (`listTools`/`invokeTool`) for playground agent
 *    execution;
 *  - the outbound pool (`listTools`/`callTool`) for the management service's
 *    reachability test and catalog sync.
 */
export const MCP_TOOLS_LIST_SERVICE_PATH = '/_internal/mcp/tools/list';
export const MCP_TOOLS_CALL_SERVICE_PATH = '/_internal/mcp/tools/call';
export const MCP_TOOLS_ENABLED_SERVICE_PATH = '/_internal/mcp/tools/enabled';
export const MCP_FEDERATION_LIST_TOOLS_SERVICE_PATH = '/_internal/mcp/federation/list-tools';
export const MCP_FEDERATION_CALL_SERVICE_PATH = '/_internal/mcp/federation/call';
export const MCP_SERVICE_ERROR_HEADER = 'x-provon-mcp-service-error';

export interface McpRuntimeBinding {
  fetch(request: Request): Promise<Response>;
}

export interface McpToolsListServiceRequest {
  caller: McpToolCaller;
}

export interface McpToolsCallServiceRequest {
  caller: McpToolCaller;
  toolName: string;
  args: unknown;
}

export type McpToolsListServiceResponse = McpToolRecord[];
export type McpToolsCallServiceResponse = McpCallToolOutput;

export interface McpToolsEnabledServiceRequest {
  caller: McpToolCaller;
}

export interface McpToolsEnabledServiceResponse {
  enabled: boolean;
}

export interface McpFederationListToolsServiceRequest {
  server: McpServerRecord;
  /** Resolved outbound header, or null for an anonymous upstream call. */
  credential: McpUpstreamCredential;
}

export interface McpFederationCallServiceRequest {
  server: McpServerRecord;
  /** Resolved outbound header, or null for an anonymous upstream call. */
  credential: McpUpstreamCredential;
  toolName: string;
  args: unknown;
}

export type McpFederationListToolsServiceResponse = McpToolRecord[];
export type McpFederationCallServiceResponse = McpCallToolOutput;

export interface McpServiceErrorResponse {
  error: string;
  message: string;
}
