import type { RequestContext } from '@provon/auth/request-context';
import {
  actorHasApiKeyCapability,
  type ApiKeyCapability,
} from '@provon/auth/credentials/api-key-capabilities';
import { hasPermission, type Permission } from '@provon/auth/access/permissions';
import { UnauthorizedError, ForbiddenError, type AuthResolver } from '@provon/auth/resolver';
import { projectRoleForActor } from '../session/actor-access.js';
import { jsonErrorResponse } from '../http/hono/responses.js';

export async function resolveRequestContext(
  auth: AuthResolver,
  request: Request,
  requestedProjectId?: string,
  runBackgroundTask?: (task: Promise<void>) => void,
): Promise<RequestContext | Response> {
  try {
    return await auth.resolve(request, requestedProjectId, runBackgroundTask);
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
      return jsonErrorResponse(
        err.status,
        err.name === 'UnauthorizedError' ? 'UNAUTHORIZED' : 'FORBIDDEN',
        err.message,
      );
    }
    throw err;
  }
}

export function isResponse(value: unknown): value is Response {
  return value instanceof Response;
}

export function requireApiKeyCapability(
  requestContext: RequestContext,
  capability: ApiKeyCapability,
): Response | null {
  if (requestContext.actor.type !== 'api_key') return null;
  if (actorHasApiKeyCapability(requestContext.actor, capability)) return null;
  return jsonErrorResponse(403, 'FORBIDDEN', `API key missing capability: ${capability}`);
}

export function requirePublicApiKey(requestContext: RequestContext): Response | null {
  if (requestContext.actor.type === 'api_key') return null;
  return jsonErrorResponse(
    401,
    'UNAUTHORIZED',
    'API key authentication is required for public API requests',
  );
}

export function requireProjectPermission(
  requestContext: RequestContext,
  permission: Permission,
): Response | null {
  const role = projectRoleForActor(requestContext, requestContext.projectId);
  if (hasPermission(role, permission)) return null;
  return jsonErrorResponse(403, 'FORBIDDEN', `missing permission: ${permission}`);
}

export function requireApiKeyCapabilityOrProjectPermission(
  requestContext: RequestContext,
  capability: ApiKeyCapability,
  permission: Permission,
): Response | null {
  if (requestContext.actor.type === 'api_key') {
    return requireApiKeyCapability(requestContext, capability);
  }
  return requireProjectPermission(requestContext, permission);
}
