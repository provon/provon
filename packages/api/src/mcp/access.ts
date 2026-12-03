import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import {
  isResponse,
  requireApiKeyCapability,
  requireProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';

/**
 * Authorization for the project-scoped MCP management routes.
 *
 * Every management route is mounted under `/v1/projects/:projectId/mcp/...` and
 * the project id is taken from the path. API-key callers must carry the
 * `mcp:manage` capability (a narrow, default-deny grant); human/service callers
 * must hold the matching project permission. There is intentionally no global
 * (non-project-scoped) management route.
 */
export async function requireMcpManage(
  authResolver: AuthResolver,
  request: Request,
  projectId: string,
): Promise<RequestContext | Response> {
  const requestContext = await resolveRequestContext(authResolver, request, projectId);
  if (isResponse(requestContext)) return requestContext;
  if (requestContext.actor.type === 'api_key') {
    return requireApiKeyCapability(requestContext, 'mcp:manage') ?? requestContext;
  }
  return requireProjectPermission(requestContext, 'project:mcp:manage') ?? requestContext;
}

export async function requireMcpRead(
  authResolver: AuthResolver,
  request: Request,
  projectId: string,
): Promise<RequestContext | Response> {
  const requestContext = await resolveRequestContext(authResolver, request, projectId);
  if (isResponse(requestContext)) return requestContext;
  if (requestContext.actor.type === 'api_key') {
    return requireApiKeyCapability(requestContext, 'mcp:manage') ?? requestContext;
  }
  return requireProjectPermission(requestContext, 'project:read') ?? requestContext;
}

export function mcpManagementUnavailableResponse(): Response {
  return jsonErrorResponse(
    501,
    'MCP_MANAGEMENT_UNAVAILABLE',
    'MCP management is not configured for this runtime.',
  );
}
