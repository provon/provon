import type { AuthResolver } from '@provon/auth/resolver';
import { UnauthorizedError, ForbiddenError } from '@provon/auth/resolver';
import type { OrganizationRequestContext, RequestContext } from '@provon/auth/request-context';
import type { ActorContext } from '@provon/auth/request-context';
import type { Context } from 'hono';
import {
  headerProjectId,
  isResponse,
  requireApiKeyCapability,
  requireProjectPermission,
  requirePublicApiKey,
  resolveRequestContext,
} from '../../auth/request-authorization.js';
import { jsonErrorResponse } from '../../http/hono/responses.js';

/**
 * Access scope for gateway management routes. Organization configuration is
 * shared, so an organization API key resolves without a project target; a
 * project target (from the path or `X-Provon-Project-Id`) is kept when present.
 */
export interface GatewayAccessContext {
  organizationId: string;
  projectId?: string;
  actor: ActorContext;
}

export interface GatewayRouteScope {
  readonly requestedProjectId?: (c: Context) => string | undefined;
  readonly apiKeyOnly?: boolean;
}

export async function resolveGatewayKeyWriteRequestContext(
  c: Context,
  scope: GatewayRouteScope,
  authResolver: AuthResolver,
): Promise<GatewayAccessContext | Response> {
  const requestContext = await requireGatewayKeyWrite(
    authResolver,
    c.req.raw,
    scope.requestedProjectId?.(c),
  );
  if (isResponse(requestContext)) return requestContext;
  if (scope.apiKeyOnly) {
    const publicApiKeyError = requirePublicApiKey(requestContext);
    if (publicApiKeyError) return publicApiKeyError;
  }
  return requestContext;
}

async function resolveGatewayAccess(
  authResolver: AuthResolver,
  request: Request,
  requestedProjectId?: string,
): Promise<GatewayAccessContext | Response> {
  const projectTarget = requestedProjectId ?? headerProjectId(request);
  if (projectTarget !== undefined) {
    const requestContext = await resolveRequestContext(authResolver, request, projectTarget);
    return isResponse(requestContext) ? requestContext : requestContext;
  }
  // No project target: resolve an organization-scoped credential (org API key
  // or project key carrying its own project).
  if (authResolver.resolveOrganization) {
    try {
      const organization: OrganizationRequestContext =
        await authResolver.resolveOrganization(request);
      const projectId =
        organization.actor.type === 'api_key' && organization.actor.apiKeyScope.type === 'project'
          ? organization.actor.apiKeyScope.projectId
          : undefined;
      return {
        organizationId: organization.organizationId,
        ...(projectId ? { projectId } : {}),
        actor: organization.actor,
      };
    } catch (err) {
      if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
        return jsonErrorResponse(
          err.status,
          err.status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
          err.message,
        );
      }
      throw err;
    }
  }
  const requestContext = await resolveRequestContext(authResolver, request);
  return isResponse(requestContext) ? requestContext : requestContext;
}

function requireAccessPermission(
  access: GatewayAccessContext,
  permission: 'project:read' | 'project:update',
): Response | null {
  if (access.actor.type === 'api_key') {
    return requireApiKeyCapability(
      access,
      permission === 'project:read' ? 'workspace:read' : 'gateway:manage',
    );
  }
  if (!access.projectId) {
    return jsonErrorResponse(403, 'FORBIDDEN', `missing permission: ${permission}`);
  }
  return requireProjectPermission(access as RequestContext, permission);
}

export async function requireGatewayKeyRead(
  authResolver: AuthResolver,
  request: Request,
  requestedProjectId?: string,
): Promise<GatewayAccessContext | Response> {
  const access = await resolveGatewayAccess(authResolver, request, requestedProjectId);
  if (isResponse(access)) return access;
  return requireAccessPermission(access, 'project:read') ?? access;
}

export async function requireGatewayKeyWrite(
  authResolver: AuthResolver,
  request: Request,
  requestedProjectId?: string,
): Promise<GatewayAccessContext | Response> {
  const access = await resolveGatewayAccess(authResolver, request, requestedProjectId);
  if (isResponse(access)) return access;
  return requireAccessPermission(access, 'project:update') ?? access;
}

export function gatewayKeysUnavailableResponse(): Response {
  return jsonErrorResponse(
    501,
    'GATEWAY_PROVIDER_KEY_MANAGER_UNAVAILABLE',
    'Gateway Provider Key management is not configured for this runtime.',
  );
}
