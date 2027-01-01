import { createGitHubRoutes, type GitHubRouteServices } from '../../github/routes.js';
import { Hono } from 'hono';
import { createAccountRoutes, type AccountRouteServices } from '../../account/routes.js';
import {
  createProjectApiKeyRoutes,
  type ProjectApiKeyRouteServices,
} from '../../api-keys/routes.js';
import {
  createGatewaySettingsRoutes,
  type GatewaySettingsRouteServices,
} from '../../gateway/settings/routes.js';
import {
  createRegistrationRoutes,
  type RegistrationRouteServices,
} from '../../auth/registration-routes.js';
import {
  createProjectConnectorRoutes,
  type ProjectConnectorRouteServices,
} from '../../connectors/routes.js';
import {
  createOrganizationRoutes,
  type OrganizationRouteServices,
} from '../../organizations/routes.js';
import { createProjectRoutes, type ProjectRouteServices } from '../../projects/routes.js';
import type { ActorRouteOptions } from '../../session/route-options.js';
import {
  createWorkspaceResourceRoutes,
  type WorkspaceRouteServices,
} from '../../workspace/routes.js';

/**
 * Every service the signed-in Workspace resources need, as one wiring point
 * for deployments.
 *
 * Each resource module declares its own slice (`AccountRouteServices`,
 * `ProjectRouteServices`, …); this is only their union. Keeping the union in the
 * composition layer is what lets resource modules stay independent of each
 * other — a shared registry in `session/` would make it depend on all of them.
 */
export interface WorkspaceSessionRouteServices
  extends
    AccountRouteServices,
    ProjectApiKeyRouteServices,
    GatewaySettingsRouteServices,
    RegistrationRouteServices,
    ProjectConnectorRouteServices,
    GitHubRouteServices,
    OrganizationRouteServices,
    ProjectRouteServices,
    WorkspaceRouteServices {}

export type WorkspaceRoutesOptions = ActorRouteOptions<WorkspaceSessionRouteServices>;

/**
 * Mounts the resources that share Workspace session handling.
 *
 * Each resource module owns every endpoint under its own URL prefix; this
 * function only decides which of them a deployment exposes. Session-only
 * resources are skipped entirely when no session services are wired.
 */
export function createWorkspaceRoutes(opts: WorkspaceRoutesOptions): Hono {
  const app = new Hono();

  app.route('/', createOrganizationRoutes(opts));
  app.route('/', createProjectRoutes(opts));

  const services = opts.sessionServices;
  if (services) {
    app.route('/', createRegistrationRoutes(services));
    app.route('/', createAccountRoutes(services));
    app.route('/', createWorkspaceResourceRoutes(services));
    app.route('/', createProjectApiKeyRoutes(services, opts.authResolver));
    app.route('/', createProjectConnectorRoutes(services));
    app.route('/', createGitHubRoutes(services));
    app.route('/', createGatewaySettingsRoutes(services, opts.authResolver));
  }

  return app;
}
