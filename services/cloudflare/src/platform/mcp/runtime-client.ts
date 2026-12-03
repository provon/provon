import type {
  McpCallToolOutput,
  McpConnectionPool,
  McpUpstreamCredential,
} from '@provon/mcp/connection-pool';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpToolRecord } from '@provon/mcp/tools';
import type {
  McpToolCaller,
  McpToolGateway,
  McpToolInvocationScope,
} from '@provon/api/mcp/tool-gateway';
import {
  MCP_FEDERATION_CALL_SERVICE_PATH,
  MCP_FEDERATION_LIST_TOOLS_SERVICE_PATH,
  MCP_TOOLS_CALL_SERVICE_PATH,
  MCP_TOOLS_ENABLED_SERVICE_PATH,
  MCP_TOOLS_LIST_SERVICE_PATH,
  type McpRuntimeBinding,
  type McpServiceErrorResponse,
  type McpToolsEnabledServiceResponse,
} from '@provon/api/mcp/runtime/internal-api';

async function postMcpService(
  binding: McpRuntimeBinding,
  path: string,
  body: unknown,
): Promise<unknown> {
  const response = await binding.fetch(
    new Request(`https://provon-mcp.internal${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  if (!response.ok) {
    let message = `MCP service request failed: ${response.status}`;
    try {
      const payload = (await response.json()) as McpServiceErrorResponse;
      if (payload.message) message = payload.message;
    } catch {
      // Error response without JSON body; keep the status message.
    }
    throw new Error(message);
  }
  return response.json();
}

/**
 * Tool gateway scope backed by the MCP Worker over a service binding. The
 * gateway state lives in the MCP Worker; each call is one JSON POST. Scope
 * memoization therefore has no meaning here — the scope is a thin forwarding
 * adapter for the playground agent execution in the API Worker.
 */
class BoundMcpToolInvocation implements McpToolInvocationScope {
  constructor(
    private readonly binding: McpRuntimeBinding,
    private readonly caller: McpToolCaller,
  ) {}

  async isEnabled(): Promise<boolean> {
    const result = (await postMcpService(this.binding, MCP_TOOLS_ENABLED_SERVICE_PATH, {
      caller: this.caller,
    })) as McpToolsEnabledServiceResponse;
    return result.enabled;
  }

  async listTools(): Promise<McpToolRecord[]> {
    return (await postMcpService(this.binding, MCP_TOOLS_LIST_SERVICE_PATH, {
      caller: this.caller,
    })) as McpToolRecord[];
  }

  async describeTool(toolName: string): Promise<McpToolRecord | null> {
    const tools = await this.listTools();
    return tools.find((tool) => tool.normalizedToolName === toolName) ?? null;
  }

  async invokeTool(toolName: string, args: unknown): Promise<McpCallToolOutput> {
    return (await postMcpService(this.binding, MCP_TOOLS_CALL_SERVICE_PATH, {
      caller: this.caller,
      toolName,
      args,
    })) as McpCallToolOutput;
  }
}

/**
 * Tool gateway client for the API Worker (playground agent execution).
 *
 * The gateway itself lives in the MCP Worker; this forwards the narrowed scope
 * over the service binding.
 */
export class CloudflareMcpToolGatewayClient implements McpToolGateway {
  constructor(private readonly binding: McpRuntimeBinding) {}

  scope(caller: McpToolCaller): McpToolInvocationScope {
    return new BoundMcpToolInvocation(this.binding, caller);
  }
}

/** Federation HTTP pool client for the API Worker management service. */
export class CloudflareMcpConnectionPoolClient implements McpConnectionPool {
  constructor(private readonly binding: McpRuntimeBinding) {}

  async listTools(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
  ): Promise<McpToolRecord[]> {
    return (await postMcpService(this.binding, MCP_FEDERATION_LIST_TOOLS_SERVICE_PATH, {
      server,
      credential,
    })) as McpToolRecord[];
  }

  async callTool(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
    toolName: string,
    args: unknown,
  ): Promise<McpCallToolOutput> {
    return (await postMcpService(this.binding, MCP_FEDERATION_CALL_SERVICE_PATH, {
      server,
      credential,
      toolName,
      args,
    })) as McpCallToolOutput;
  }
}
