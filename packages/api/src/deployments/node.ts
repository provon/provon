import type { Hono } from 'hono';
import { createBaseApp } from '../http/hono/app.js';
import { createGatewayServiceRoutes } from '../gateway/proxy/service-routes.js';
import { createOtlpRoute } from '../observability/otlp-route.js';
import { createMcpProxyRoutes } from '../mcp/proxy/routes.js';
import { createAgentHookGuardrailEvaluationRoutes } from '../agent-hooks/guardrail-evaluation-routes.js';
import {
  apiRouteCapabilitySet,
  requireRoutes,
  rejectUnsupportedRoutes,
  type ApiDeploymentInput,
  type ApiDeploymentFactory,
} from './route-modules.js';
import { createWorkspaceDeploymentRoutes } from './routes/workspace-deployment-routes.js';

/**
 * The API as deployed by `services/node-server`.
 *
 * A deployment is a route selection, not an application: it declares which of
 * the route modules in `ApiRouteModules` this target may mount, rejects
 * anything outside that set, and fails fast on anything it needs but was not
 * given.
 *
 * Node is a strict superset of the other two. It is the only target that can
 * mount `gatewayProxy` and `mcpProxy`, which need a long-lived process.
 */
const NODE_DEPLOYMENT_ROUTES = apiRouteCapabilitySet([
  'agentHooks',
  'otlp',
  'traces',
  'modelPricing',
  'dashboards',
  'telemetry',
  'gatewayManagement',
  'gatewayProxy',
  'workspace',
  'diagnostics',
  'rules',
  'playground',
  'mcpManagement',
  'mcpProxy',
  'webhooks',
] as const);

export const createNodeDeployment: ApiDeploymentFactory = (input: ApiDeploymentInput): Hono => {
  rejectUnsupportedRoutes(input.routes, NODE_DEPLOYMENT_ROUTES, 'the node deployment');
  requireRoutes(
    input.routes,
    [
      'otlp',
      'traces',
      'modelPricing',
      'dashboards',
      'telemetry',
      'gatewayManagement',
      'gatewayProxy',
      'workspace',
    ],
    'the node deployment',
  );
  const app = createBaseApp(input.base);
  if (input.routes.agentHooks)
    app.route('/', createAgentHookGuardrailEvaluationRoutes(input.routes.agentHooks));
  if (input.routes.otlp) app.route('/', createOtlpRoute(input.routes.otlp));
  app.route('/', createWorkspaceDeploymentRoutes(input.routes));
  if (input.routes.gatewayProxy) {
    app.route('/', createGatewayServiceRoutes(input.routes.gatewayProxy));
  }
  if (input.routes.mcpProxy) {
    app.route('/', createMcpProxyRoutes(input.routes.mcpProxy));
  }
  return app;
};
