import type { Context } from 'hono';
import type { Permission } from '@provon/auth/access/permissions';
import type { SessionUser } from '@provon/tenancy/session-user';
import { hasPermission } from '@provon/auth/access/permissions';
import { ForbiddenError } from '@provon/auth/resolver';
import { sessionRequired, sessionRoute } from './session-route.js';
import type { SessionRouteServices } from './route-options.js';

/**
 * Session route for organization-owned configuration (rules, memories, models,
 * API keys). The caller must hold a session whose organization membership
 * grants `permission`; the handler receives the verified user.
 */
export function organizationSessionRoute(
  c: Context,
  services: SessionRouteServices | undefined,
  organizationId: string,
  permission: Permission,
  handler: (user: SessionUser) => Promise<Response>,
): Promise<Response> {
  if (!services) return Promise.resolve(sessionRequired(c));
  return sessionRoute(c, services, async (user) => {
    const organization = user.organizations.find((candidate) => candidate.id === organizationId);
    if (!organization || !hasPermission(organization.role, permission)) {
      throw new ForbiddenError('Forbidden');
    }
    return handler(user);
  });
}
