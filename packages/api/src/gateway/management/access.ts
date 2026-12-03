import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import type { Context } from 'hono';
import {
  isResponse,
  requireApiKeyCapability,
  requireProjectPermission,
  requirePublicApiKey,
  resolveRequestContext,
} from '../../auth/request-authorization.js';
import { jsonErrorResponse } from '../../http/hono/responses.js';

export interface GatewayRouteScope {
  readonly requestedProjectId?: (c: Context) => string | undefined;
  readonly apiKeyOnly?: boolean;
}

export async function resolveGatewayKeyWriteRequestContext(
  c: Context,
  scope: GatewayRouteScope,
  authResolver: AuthResolver,
): Promise<RequestContext | Response> {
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

async function requireGatewayKeyReadImpl(
  authResolver: AuthResolver,
  request: Request,
  projectId?: string,
): Promise<RequestContext | Response> {
  const requestContext = await resolveRequestContext(authResolver, request, projectId);
  if (isResponse(requestContext)) return requestContext;
  if (requestContext.actor.type === 'api_key') {
    return requireApiKeyCapability(requestContext, 'workspace:read') ?? requestContext;
  }
  return requireProjectPermission(requestContext, 'project:read') ?? requestContext;
}

async function requireGatewayKeyWriteImpl(
  authResolver: AuthResolver,
  request: Request,
  projectId?: string,
): Promise<RequestContext | Response> {
  const requestContext = await resolveRequestContext(authResolver, request, projectId);
  if (isResponse(requestContext)) return requestContext;
  if (requestContext.actor.type === 'api_key') {
    return requireApiKeyCapability(requestContext, 'gateway:manage') ?? requestContext;
  }
  return requireProjectPermission(requestContext, 'project:update') ?? requestContext;
}

export function requireGatewayKeyRead(
  authResolver: AuthResolver,
  request: Request,
  projectId?: string,
): Promise<RequestContext | Response> {
  return requireGatewayKeyReadImpl(authResolver, request, projectId);
}

export function requireGatewayKeyWrite(
  authResolver: AuthResolver,
  request: Request,
  projectId?: string,
): Promise<RequestContext | Response> {
  return requireGatewayKeyWriteImpl(authResolver, request, projectId);
}

export function gatewayKeysUnavailableResponse(): Response {
  return jsonErrorResponse(
    501,
    'GATEWAY_PROVIDER_KEY_MANAGER_UNAVAILABLE',
    'Gateway Provider Key management is not configured for this runtime.',
  );
}
