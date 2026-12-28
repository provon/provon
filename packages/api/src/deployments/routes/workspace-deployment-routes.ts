import { Hono } from 'hono';
import { createDashboardRoutes } from '../../dashboards/routes.js';
import { createGatewayManagementRoutes } from '../../gateway/management/routes.js';
import { createModelPricingRoutes } from '../../model-pricing/routes.js';
import { createTelemetryRoutes } from '../../observability/telemetry/routes.js';
import { createTraceRoutes } from '../../observability/traces/routes.js';
import { createChecksRoutes } from '../../checks/routes.js';
import { createRulesRoutes } from '../../rules/routes.js';
import { createGuardRoutes } from '../../guard/guard-routes.js';
import { createWorkspaceRoutes } from './workspace.js';
import { createPlaygroundRoutes } from '../../playground/routes.js';
import { createMcpManagementRoutes } from '../../mcp/management/routes.js';
import { createWebhookRoutes } from '../../webhooks/routes.js';
import { createMemoryRoutes } from '../../memory/memory-routes.js';
import { createTaskRoutes } from '../../tasks/routes.js';
import { createQuestionRoutes } from '../../questions/routes.js';
import type { ApiRouteModules } from '../route-modules.js';

/**
 * The route modules every Workspace-facing deployment shares.
 *
 * "Workspace" here is the tenancy domain — organizations, projects, accounts,
 * API keys — not the browser client, which is the workbench in
 * `packages/app`. These files build route groups rather than deployments,
 * which is why they live in `routes/` and not `deployments/`.
 */
export function createWorkspaceDeploymentRoutes(routes: ApiRouteModules): Hono {
  const app = new Hono();

  if (routes.traces) app.route('/', createTraceRoutes(routes.traces));
  if (routes.modelPricing) app.route('/', createModelPricingRoutes(routes.modelPricing));
  if (routes.dashboards) app.route('/', createDashboardRoutes(routes.dashboards));
  if (routes.telemetry) app.route('/', createTelemetryRoutes(routes.telemetry));
  if (routes.workspace) app.route('/', createWorkspaceRoutes(routes.workspace));
  if (routes.checks) app.route('/', createChecksRoutes(routes.checks));
  if (routes.rules) app.route('/', createRulesRoutes(routes.rules));
  if (routes.guard) app.route('/', createGuardRoutes(routes.guard));
  if (routes.gatewayManagement) {
    app.route('/', createGatewayManagementRoutes(routes.gatewayManagement));
  }
  if (routes.playground) app.route('/', createPlaygroundRoutes(routes.playground));
  if (routes.mcpManagement) {
    app.route('/', createMcpManagementRoutes(routes.mcpManagement));
  }
  if (routes.webhooks) {
    app.route('/', createWebhookRoutes(routes.webhooks));
  }
  if (routes.memory) {
    app.route('/', createMemoryRoutes(routes.memory));
  }
  if (routes.tasks) {
    app.route('/', createTaskRoutes(routes.tasks));
  }
  if (routes.questions) {
    app.route('/', createQuestionRoutes(routes.questions));
  }

  return app;
}
