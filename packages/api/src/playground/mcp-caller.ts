import type { RequestContext } from '@provon/auth/request-context';
import type { McpToolCaller, McpToolGateway } from '../mcp/tool-gateway.js';

export function mcpCallerFromRequestContext(context: RequestContext): McpToolCaller | null {
  if (context.actor.type === 'api_key') {
    return {
      projectId: context.projectId,
      organizationId: context.organizationId,
      principal: { kind: 'api_key', ref: context.actor.apiKeyId },
    };
  }
  if (context.actor.type === 'user') {
    return {
      projectId: context.projectId,
      organizationId: context.organizationId,
      principal: { kind: 'user', ref: context.actor.userId },
    };
  }
  return null;
}

export async function listAuthorizedMcpTools(toolGateway: McpToolGateway, context: RequestContext) {
  const caller = mcpCallerFromRequestContext(context);
  return caller ? toolGateway.scope(caller).listTools() : [];
}
