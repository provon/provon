import { Hono } from 'hono';
import type { SessionUser } from '@provon/tenancy/session-user';
import type { SessionRouteServices } from '../session/route-options.js';
import type { OrganizationManagementService } from '../organizations/service.js';
import type { ProjectSettingsService } from '../projects/service.js';
import type { CreatedProjectApiKey, ProvisionedWorkspaceProject } from '../workbench/api-types.js';
import { sessionRoute } from '../session/session-route.js';
import { readJsonObject, inputObject } from '../session/request-parsing.js';
import type { WorkspaceSummaryService } from './service.js';
import { workspaceInitializationInput, workspaceProvisionInput } from './inputs.js';

export interface WorkspaceRouteServices extends SessionRouteServices {
  workspace: WorkspaceSummaryService;
  organizationManagement: OrganizationManagementService;
  projectSettings: ProjectSettingsService;
}

/**
 * The `/v1/workspace*` endpoints: what a signed-in user can see and set up
 * before picking a specific organization or project.
 *
 * A "workspace" here is the whole of one user's world — every organization and
 * project they can reach — so this is the request the workbench makes first, to
 * render navigation and decide where to land them. It is a read-through over
 * `organizations/` and `projects/` rather than a store of its own.
 *
 * Three endpoints, all keyed to the session user:
 *   GET  /v1/workspace                — the full summary
 *   GET  /v1/workspace-initialization — suggested names for a first-run user
 *   PUT  /v1/workspace-initialization — create that first organization+project
 *   POST /v1/workspace/provision      — same, then rename to caller's choices
 */
export function createWorkspaceResourceRoutes(services: WorkspaceRouteServices): Hono {
  const app = new Hono();

  app.get('/v1/workspace', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(await services.workspace.getWorkspaceSummary(user.id)),
    ),
  );

  app.get('/v1/workspace-initialization', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(
        services.workspace.getInitialWorkspaceDefaults({
          userId: user.id,
          email: user.email,
          name: user.name,
        }),
      ),
    ),
  );

  app.put('/v1/workspace-initialization', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const input = workspaceInitializationInput(inputObject(body));
      return c.json(
        await services.workspace.ensureInitialWorkspace({
          userId: user.id,
          email: user.email,
          name: user.name,
          organizationName: input.organizationName,
          projectName: input.projectName,
        }),
      );
    }),
  );

  app.post('/v1/workspace/provision', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const input = workspaceProvisionInput(inputObject(body));
      const initial = await services.workspace.ensureInitialWorkspace({
        userId: user.id,
        email: user.email,
        name: user.name,
        organizationName: input.organizationName,
        projectName: input.projectName,
      });
      const project = await provisionWorkspaceProject(services, user, initial, input);
      return c.json(project, 201);
    }),
  );

  return app;
}

async function provisionWorkspaceProject(
  services: WorkspaceRouteServices,
  user: SessionUser,
  initial: { organizationId: string; projectId: string; apiKey?: CreatedProjectApiKey },
  input: { organizationName?: string; projectName?: string },
): Promise<ProvisionedWorkspaceProject> {
  const workspace = await services.workspace.getWorkspaceSummary(user.id);
  const project = workspace.projects.find((candidate) => candidate.id === initial.projectId);
  if (!project) {
    throw new Error('Initial workspace project was not available after provisioning.');
  }

  const desiredOrganizationName = input.organizationName?.trim() ?? '';
  const organization = workspace.organizations.find(
    (candidate) => candidate.id === initial.organizationId,
  );
  if (desiredOrganizationName && organization && desiredOrganizationName !== organization.name) {
    await services.organizationManagement.updateOrganizationForUser(user, organization.id, {
      name: desiredOrganizationName,
    });
  }

  const desiredProjectName = input.projectName?.trim() ?? '';
  if (desiredProjectName && desiredProjectName !== project.name) {
    const updated = await services.projectSettings.updateProjectForUser(user, project.id, {
      name: desiredProjectName,
    });
    return { ...project, name: updated.name, slug: updated.slug, apiKey: initial.apiKey };
  }

  return initial.apiKey ? { ...project, apiKey: initial.apiKey } : project;
}
