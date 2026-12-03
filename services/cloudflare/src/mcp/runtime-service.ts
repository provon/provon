import {
  MCP_FEDERATION_CALL_SERVICE_PATH,
  MCP_FEDERATION_LIST_TOOLS_SERVICE_PATH,
  MCP_TOOLS_CALL_SERVICE_PATH,
  MCP_TOOLS_ENABLED_SERVICE_PATH,
  MCP_TOOLS_LIST_SERVICE_PATH,
  type McpFederationCallServiceRequest,
  type McpFederationCallServiceResponse,
  type McpFederationListToolsServiceRequest,
  type McpFederationListToolsServiceResponse,
  type McpServiceErrorResponse,
  type McpToolsCallServiceRequest,
  type McpToolsCallServiceResponse,
  type McpToolsEnabledServiceRequest,
  type McpToolsEnabledServiceResponse,
  type McpToolsListServiceRequest,
  type McpToolsListServiceResponse,
} from '@provon/api/mcp/runtime/internal-api';
import { json } from '../platform/durable-object-actor.js';
import type { McpWorkerRuntime } from './composition.js';

function errorResponse(status: number, error: string, message: string): Response {
  return json({ error, message } satisfies McpServiceErrorResponse, status);
}

/**
 * Service-binding RPC surface for the MCP Worker.
 *
 * The API Worker calls this through the `PROVON_MCP` service binding:
 *  - `tools/list` + `tools/call` forward to the local tool gateway (used by
 *    playground agent execution in the API Worker);
 *  - `federation/list-tools` + `federation/call` forward to the outbound
 *    connection pool (used by the management service's reachability test and
 *    catalog sync).
 */
export async function handleMcpRuntimeRequest(
  request: Request,
  runtime: McpWorkerRuntime,
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(405, 'mcp_method_not_allowed', 'MCP service requests must be POST');
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, 'mcp_invalid_json', 'Request body must be JSON');
  }

  try {
    switch (new URL(request.url).pathname) {
      case MCP_TOOLS_LIST_SERVICE_PATH: {
        const { caller } = body as McpToolsListServiceRequest;
        const result = await runtime.toolGateway.scope(caller).listTools();
        return json(result satisfies McpToolsListServiceResponse);
      }
      case MCP_TOOLS_ENABLED_SERVICE_PATH: {
        const { caller } = body as McpToolsEnabledServiceRequest;
        const enabled = await runtime.toolGateway.scope(caller).isEnabled();
        return json({ enabled } satisfies McpToolsEnabledServiceResponse);
      }
      case MCP_TOOLS_CALL_SERVICE_PATH: {
        const { caller, toolName, args } = body as McpToolsCallServiceRequest;
        const result = await runtime.toolGateway.scope(caller).invokeTool(toolName, args);
        return json(result satisfies McpToolsCallServiceResponse);
      }
      case MCP_FEDERATION_LIST_TOOLS_SERVICE_PATH: {
        const { server, credential } = body as McpFederationListToolsServiceRequest;
        const result = await runtime.pool.listTools(server, credential);
        return json(result satisfies McpFederationListToolsServiceResponse);
      }
      case MCP_FEDERATION_CALL_SERVICE_PATH: {
        const { server, credential, toolName, args } = body as McpFederationCallServiceRequest;
        const result = await runtime.pool.callTool(server, credential, toolName, args);
        return json(result satisfies McpFederationCallServiceResponse);
      }
      default:
        return errorResponse(404, 'mcp_unknown_service', 'Unknown MCP service path');
    }
  } catch (error) {
    return errorResponse(
      502,
      'mcp_runtime_failed',
      error instanceof Error ? error.message : String(error),
    );
  }
}
