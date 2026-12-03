import { Hono } from 'hono';
import type { OrganizationManagementService } from './service.js';
import { type CreateOrganizationInput } from '@provon/tenancy/workspace-store';
import { ForbiddenError } from '@provon/auth/resolver';
import { membershipRoleAtLeast } from '@provon/auth/access/roles';
import {
  isResponse,
  requireApiKeyCapability,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { workspaceErrorResponse } from '../session/error-response.js';
import { sessionUserForRequest, sessionRoute } from '../session/session-route.js';
import { readJsonObject, inputObject } from '../session/request-parsing.js';
import {
  filterOrganizationsForActor,
  organizationRoleForActor,
  requireActorUserId,
} from '../session/actor-access.js';
import {
  allowAllOperationPolicy,
  noopWorkspaceLifecycleHooks,
  type OperationPolicy,
  type WorkspaceLifecycleHooks,
} from '../session/operation-policy.js';
import {
  requireSystemCatalog,
  type ActorRouteOptions,
  type SessionRouteServices,
} from '../session/route-options.js';
import {
  organizationInvitationInput,
  organizationMemberRoleInput,
  organizationUpdateInput,
} from './inputs.js';

export interface OrganizationRouteServices extends SessionRouteServices {
  organizationManagement: OrganizationManagementService;
}

/**
 * All `/v1/organizations` endpoints.
 *
 * Collection endpoints serve both cookie sessions and API keys, so they resolve
 * the actor themselves. The remaining endpoints are session-only and are mounted
 * just when session services are wired.
 */
export function createOrganizationRoutes(opts: ActorRouteOptions<OrganizationRouteServices>): Hono {
  const app = new Hono();

  app.get('/v1/organizations', async (c) => {
    const sessionUser = await sessionUserForRequest(opts, c.req.raw);
    if (sessionUser) {
      return c.json(await opts.store.listOrganizations(sessionUser.id));
    }
    const requestContext = await resolveRequestContext(opts.authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const capabilityError = requireApiKeyCapability(requestContext, 'workspace:read');
    if (capabilityError) return capabilityError;

    // Project-scoped API keys resolve their single organization by primary key
    // instead of listing and filtering every active organization.
    if (requestContext.actor.type === 'api_key') {
      const organization = await requireSystemCatalog(opts).getOrganization(
        requestContext.organizationId,
      );
      return c.json(organization ? [{ ...organization, role: 'VIEWER' as const }] : []);
    }

    const organizations = filterOrganizationsForActor(
      requestContext.actor.type === 'user'
        ? await opts.store.listOrganizations(requestContext.actor.userId)
        : (await requireSystemCatalog(opts).listOrganizations()).map((organization) => ({
            ...organization,
            role: organizationRoleForActor(requestContext, organization.id),
          })),
      requestContext,
    );
    return c.json(organizations);
  });

  if (opts.organizationManagement !== false) {
    app.post('/v1/organizations', async (c) => {
      try {
        const policy: OperationPolicy = opts.operationPolicy ?? allowAllOperationPolicy;
        const sessionUser = await sessionUserForRequest(opts, c.req.raw);
        if (sessionUser) {
          if (!sessionUser.canCreateOrganizations) {
            throw new ForbiddenError('actor cannot create organizations');
          }
          // Authoritative membership rows when the store supplies them; narrow
          // community mocks that only stub create methods fall back to the session
          // snapshot without changing production behavior.
          const memberships =
            typeof opts.store.listOrganizations === 'function'
              ? await opts.store.listOrganizations(sessionUser.id)
              : sessionUser.organizations;
          let sponsorOrganizationId = '';
          if (memberships.length > 0) {
            const sponsor = memberships.find((organization) =>
              membershipRoleAtLeast(organization.role, 'ADMIN'),
            );
            if (!sponsor) {
              throw new ForbiddenError('actor cannot create organizations');
            }
            sponsorOrganizationId = sponsor.id;
            await policy.assertCreateOrganization({
              sponsorOrganizationId: sponsor.id,
              subject: { organizationCount: memberships.length },
            });
          } else {
            await policy.assertCreateOrganization({
              sponsorOrganizationId: '',
              subject: { organizationCount: 0 },
            });
          }
          const data = (await c.req.json()) as Partial<CreateOrganizationInput>;
          const organization = await opts.store.createOrganization({
            actorUserId: sessionUser.id,
            name: data.name ?? '',
          });
          await notifyOrganizationCreated(opts.workspaceLifecycleHooks, {
            organizationId: organization.id,
            actorUserId: sessionUser.id,
            sponsorOrganizationId,
          });
          return c.json(organization, 201);
        }
        const requestContext = await resolveRequestContext(opts.authResolver, c.req.raw);
        if (isResponse(requestContext)) return requestContext;
        if (
          requestContext.actor.type !== 'user' ||
          !requestContext.actor.workspace.canCreateOrganizations
        ) {
          throw new ForbiddenError('actor cannot create organizations');
        }
        const organizations = await opts.store.listOrganizations(requestContext.actor.userId);
        const sponsor = organizations.find((organization) =>
          membershipRoleAtLeast(organization.role, 'ADMIN'),
        );
        if (organizations.length > 0 && !sponsor) {
          throw new ForbiddenError('actor cannot create organizations');
        }
        const sponsorOrganizationId = sponsor?.id ?? '';
        await policy.assertCreateOrganization({
          sponsorOrganizationId,
          subject: { organizationCount: organizations.length },
        });

        const data = (await c.req.json()) as Partial<CreateOrganizationInput>;
        const organization = await opts.store.createOrganization({
          actorUserId: requireActorUserId(requestContext),
          name: data.name ?? '',
        });
        await notifyOrganizationCreated(opts.workspaceLifecycleHooks, {
          organizationId: organization.id,
          actorUserId: requireActorUserId(requestContext),
          sponsorOrganizationId,
        });
        return c.json(organization, 201);
      } catch (error) {
        return workspaceErrorResponse(error);
      }
    });
  }

  /**
   * Post-create bootstrap notification. The public row already exists, so a
   * transient bootstrap write failure must never roll the organization back; the
   * composition keeps its bootstrap idempotent and retries on the next commercial
   * read. The community build supplies no hooks and this becomes a no-op.
   */
  async function notifyOrganizationCreated(
    hooks: WorkspaceLifecycleHooks | undefined,
    event: { organizationId: string; actorUserId: string; sponsorOrganizationId?: string },
  ): Promise<void> {
    const hook = hooks?.onOrganizationCreated ?? noopWorkspaceLifecycleHooks.onOrganizationCreated;
    if (!hook) return;
    try {
      await hook(event);
    } catch {
      // Retryable commercial bootstrap failure; the public organization row is
      // already committed and later commercial entrypoints converge idempotently.
    }
  }

  const services = opts.sessionServices;
  if (!services) return app;

  app.get('/v1/organizations/:organizationId', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.organizationManagement.getOrganizationForUser(
          user,
          c.req.param('organizationId') ?? '',
        ),
      ),
    ),
  );

  app.patch('/v1/organizations/:organizationId', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.organizationManagement.updateOrganizationForUser(
          user,
          c.req.param('organizationId') ?? '',
          organizationUpdateInput(inputObject(body)),
        ),
      );
    }),
  );

  app.post('/v1/organizations/:organizationId/invitations', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.organizationManagement.createOrganizationInvitationForUser(
          user,
          c.req.param('organizationId') ?? '',
          organizationInvitationInput(inputObject(body)),
        ),
        201,
      );
    }),
  );

  app.delete('/v1/organizations/:organizationId/invitations/:invitationId', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.organizationManagement.revokeOrganizationInvitationForUser(
          user,
          c.req.param('organizationId') ?? '',
          { invitationId: c.req.param('invitationId') ?? '' },
        ),
      ),
    ),
  );

  app.post('/v1/organization-invitations/:token/accept', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.organizationManagement.acceptOrganizationInvitation(
          user,
          c.req.param('token') ?? '',
        ),
      ),
    ),
  );

  app.patch('/v1/organizations/:organizationId/members/:memberId', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.organizationManagement.updateOrganizationMemberRoleForUser(
          user,
          c.req.param('organizationId') ?? '',
          {
            memberId: c.req.param('memberId') ?? '',
            role: organizationMemberRoleInput(inputObject(body)),
          },
        ),
      );
    }),
  );

  app.delete('/v1/organizations/:organizationId/members/:memberId', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.organizationManagement.removeOrganizationMemberForUser(
          user,
          c.req.param('organizationId') ?? '',
          { memberId: c.req.param('memberId') ?? '' },
        ),
      ),
    ),
  );

  return app;
}
