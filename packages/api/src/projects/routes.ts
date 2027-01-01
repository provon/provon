import { Hono } from 'hono';
import { type CreateProjectInput } from '@provon/tenancy/workspace-store';
import { membershipRoleAtLeast } from '@provon/auth/access/roles';
import { ForbiddenError } from '@provon/auth/resolver';
import {
  headerProjectId,
  isResponse,
  requireApiKeyCapability,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { workspaceErrorResponse } from '../session/error-response.js';
import { sessionUserForRequest, sessionRoute } from '../session/session-route.js';
import { readJsonObject, inputObject, roleField } from '../session/request-parsing.js';
import {
  assertOrganizationProjectCreateAllowed,
  assertOrganizationReadable,
  filterProjectsForActor,
  projectRoleForActor,
  requireActorUserId,
} from '../session/actor-access.js';
import { allowAllOperationPolicy, type OperationPolicy } from '../session/operation-policy.js';
import type { WorkspaceLifecycleHooks } from '../session/operation-policy.js';
import {
  requireSystemCatalog,
  type ActorRouteOptions,
  type SessionRouteServices,
} from '../session/route-options.js';
import type { GatewaySettingsService } from '../gateway/settings/service.js';
import type { ProjectApiKeyService } from '../api-keys/service.js';
import type { ProjectSettingsService } from './service.js';

interface CreateProjectRequestOptions {
  /** Session callers may ask for the project's first API key in the create response. */
  createDefaultApiKey?: boolean;
}

export interface ProjectRouteServices extends SessionRouteServices {
  projectSettings: ProjectSettingsService;
  projectApiKeys: ProjectApiKeyService;
  gateway: GatewaySettingsService;
}

/**
 * All `/v1/projects` endpoints.
 *
 * Collection endpoints serve both cookie sessions and API keys, so they resolve
 * the actor themselves. The remaining endpoints are session-only and are mounted
 * just when session services are wired.
 */
export function createProjectRoutes(opts: ActorRouteOptions<ProjectRouteServices>): Hono {
  const app = new Hono();

  app.get('/v1/projects', async (c) => {
    const sessionUser = await sessionUserForRequest(opts, c.req.raw);
    if (sessionUser) {
      return c.json(await opts.store.listProjects(sessionUser.id, c.req.query('organizationId')));
    }
    // Organization-scoped API keys have no project target: list the projects
    // they can reach (the whole organization, or their single project).
    if (!headerProjectId(c.req.raw) && opts.authResolver.resolveOrganization) {
      try {
        const orgContext = await opts.authResolver.resolveOrganization(c.req.raw);
        if (orgContext.actor.type === 'api_key') {
          const capabilityError = requireApiKeyCapability(orgContext, 'workspace:read');
          if (capabilityError) return capabilityError;
          const organizationId = c.req.query('organizationId');
          if (organizationId && organizationId !== orgContext.organizationId) return c.json([]);
          if (orgContext.actor.apiKeyScope.type === 'project') {
            const project = await requireSystemCatalog(opts).getProject(
              orgContext.actor.apiKeyScope.projectId,
            );
            return c.json(project ? [{ ...project, role: 'VIEWER' as const }] : []);
          }
          const projects = await requireSystemCatalog(opts).listProjects(orgContext.organizationId);
          return c.json(projects.map((project) => ({ ...project, role: 'VIEWER' as const })));
        }
      } catch {
        // Fall through to project-based resolution.
      }
    }
    const requestContext = await resolveRequestContext(opts.authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const capabilityError = requireApiKeyCapability(requestContext, 'workspace:read');
    if (capabilityError) return capabilityError;

    const organizationId = c.req.query('organizationId');
    if (organizationId) assertOrganizationReadable(requestContext, organizationId);

    // Project-scoped API keys resolve their single project by primary key
    // instead of listing and filtering every active project.
    if (requestContext.actor.type === 'api_key') {
      const project = await requireSystemCatalog(opts).getProject(requestContext.projectId);
      return c.json(
        project ? [{ ...project, role: projectRoleForActor(requestContext, project.id) }] : [],
      );
    }

    const projects = filterProjectsForActor(
      requestContext.actor.type === 'user'
        ? await opts.store.listProjects(requestContext.actor.userId, organizationId)
        : (await requireSystemCatalog(opts).listProjects(organizationId)).map((project) => ({
            ...project,
            role: projectRoleForActor(requestContext, project.id),
          })),
      requestContext,
      organizationId,
    );
    return c.json(projects);
  });

  app.post('/v1/projects', async (c) => {
    try {
      const policy: OperationPolicy = opts.operationPolicy ?? allowAllOperationPolicy;
      const sessionUser = await sessionUserForRequest(opts, c.req.raw);
      if (sessionUser) {
        const data = (await c.req.json()) as Partial<CreateProjectInput> &
          CreateProjectRequestOptions;
        const organizationId = data.organizationId ?? '';
        const organization = sessionUser.organizations.find(
          (candidate) => candidate.id === organizationId,
        );
        if (!organization || !membershipRoleAtLeast(organization.role, 'MEMBER')) {
          throw new ForbiddenError('actor cannot create projects in organization');
        }
        // RBAC (role) is enforced above; the optional neutral operation policy
        // (community default: admitted) is consulted for every deployment.
        // Prefer the authoritative system catalog count (total active projects
        // in the organization) over the cached session snapshot when the
        // composition provides a catalog; the snapshot remains the community
        // fallback.
        const projectCount = opts.catalog
          ? (await opts.catalog.listProjects(organizationId)).length
          : organization.projects.length;
        const decision = await policy.assertCreateProject({
          organizationId,
          subject: { projectCount },
        });
        const project = await opts.store.createProject({
          actorUserId: sessionUser.id,
          organizationId,
          name: data.name ?? '',
          description: data.description,
          maxActiveProjects: decision?.maxActiveProjects,
        });
        await notifyProjectCreated(opts.workspaceLifecycleHooks, {
          organizationId,
          projectId: project.id,
          actorUserId: sessionUser.id,
        });
        const apiKey =
          data.createDefaultApiKey === true
            ? await issueDefaultKey(opts.sessionServices, organizationId, sessionUser.id)
            : undefined;
        return c.json(apiKey ? { ...project, apiKey } : project, 201);
      }
      const requestContext = await resolveRequestContext(opts.authResolver, c.req.raw);
      if (isResponse(requestContext)) return requestContext;

      const data = (await c.req.json()) as Partial<CreateProjectInput>;
      const organizationId = data.organizationId ?? '';
      const capabilityError = requireApiKeyCapability(requestContext, 'workspace:write');
      if (capabilityError) return capabilityError;
      // Bearer-authenticated callers use the same policy as cookie sessions.
      // Project-scoped API keys remain unable to create projects: the RBAC check
      // below still rejects them after policy evaluation.
      const existingProjects = await requireSystemCatalog(opts).listProjects(organizationId);
      const decision = await policy.assertCreateProject({
        organizationId,
        subject: { projectCount: existingProjects.length },
      });
      assertOrganizationProjectCreateAllowed(requestContext, organizationId);
      const actorUserId = requireActorUserId(requestContext);
      const project = await opts.store.createProject({
        actorUserId,
        organizationId,
        name: data.name ?? '',
        description: data.description,
        maxActiveProjects: decision?.maxActiveProjects,
      });
      await notifyProjectCreated(opts.workspaceLifecycleHooks, {
        organizationId,
        projectId: project.id,
        actorUserId,
      });
      return c.json(project, 201);
    } catch (error) {
      return workspaceErrorResponse(error);
    }
  });

  /**
   * Post-create notification. Commercial hooks are best-effort after the public row
   * commits; transient failures converge idempotently on a later entrypoint and
   * never roll the public project back.
   */
  async function notifyProjectCreated(
    hooks: WorkspaceLifecycleHooks | undefined,
    event: { organizationId: string; projectId: string; actorUserId: string },
  ): Promise<void> {
    const hook = hooks?.onProjectCreated;
    if (!hook) return;
    try {
      await hook(event);
    } catch {
      // Retryable commercial bootstrap failure; the public row already exists.
    }
  }

  /**
   * Best-effort default organization key for a project that was just created.
   * Keys are organization-scoped, so an organization with an active default
   * key gets none (the secret cannot be shown again). A failure never rolls
   * the project back; the Workbench Connect step can create a key on demand.
   */
  async function issueDefaultKey(
    services: ProjectRouteServices | undefined,
    organizationId: string,
    createdByUserId: string,
  ) {
    if (!services) return undefined;
    try {
      return await services.projectApiKeys.createDefaultKeyForNewOrganization({
        organizationId,
        createdByUserId,
      });
    } catch {
      return undefined;
    }
  }

  const services = opts.sessionServices;
  if (!services) return app;

  app.get('/v1/projects/:projectId', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectSettings.getProjectForUser(user, c.req.param('projectId') ?? ''),
      ),
    ),
  );

  app.get('/v1/projects/:projectId/setup-status', async (c) =>
    sessionRoute(c, services, async (user) => {
      const projectId = c.req.param('projectId') ?? '';
      const [apiKeys, gateway] = await Promise.all([
        services.projectApiKeys.listForProjectUser(user, projectId),
        services.gateway.getForProjectUser(user, projectId),
      ]);
      return c.json({
        maskedApiKey: apiKeys[0]?.maskedSecretKey ?? '',
        gateway,
      });
    }),
  );

  app.patch('/v1/projects/:projectId', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.projectSettings.updateProjectForUser(
          user,
          c.req.param('projectId') ?? '',
          inputObject(body),
        ),
      );
    }),
  );

  app.delete('/v1/projects/:projectId', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectSettings.deleteProjectForUser(user, c.req.param('projectId') ?? ''),
      ),
    ),
  );

  app.put('/v1/projects/:projectId/members/:userId', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(
        await services.projectSettings.setProjectMemberRoleForUser(
          user,
          c.req.param('projectId') ?? '',
          {
            userId: c.req.param('userId') ?? '',
            role: roleField(inputObject(body), 'role'),
          },
        ),
      );
    }),
  );

  app.delete('/v1/projects/:projectId/members/:userId', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        await services.projectSettings.removeProjectMemberRoleForUser(
          user,
          c.req.param('projectId') ?? '',
          { userId: c.req.param('userId') ?? '' },
        ),
      ),
    ),
  );

  return app;
}
