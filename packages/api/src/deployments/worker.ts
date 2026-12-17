import type { Hono } from 'hono';
import { createBaseApp } from '../http/hono/app.js';
import {
  apiRouteCapabilitySet,
  requireRoutes,
  rejectUnsupportedRoutes,
  type ApiDeploymentInput,
  type ApiDeploymentFactory,
} from './route-modules.js';
import { createWorkspaceDeploymentRoutes } from './routes/workspace-deployment-routes.js';
import { createAgentHookGuardrailEvaluationRoutes } from '../agent-hooks/guardrail-evaluation-routes.js';

/**
 * The API as deployed by `services/cloudflare` (`wrangler.api.toml`).
 *
 * The route modules it omits are not missing features — each is served by a
 * different process or Worker:
 *
 *   gatewayProxy
 *       needs a long-lived process / stateful data plane; only the Node
 *       deployment mounts it.
 *   otlp
 *       ingest is its own deployed Worker (`wrangler.otel.toml`, built from
 *       `createOtlpDeployment`), so the API Worker sets `includeOtlp: false`
 *       and never sees ingest traffic.
 *   mcpProxy
 *       the MCP data plane is its own deployed Worker (`wrangler.mcp.toml`,
 *       built from `createMcpDeployment`): the streamable-HTTP ingress, the
 *       HTTP + OpenAPI egress, hosted tools, and the project-keyed
 *       session/rate-limit Durable Object all run there. The API Worker keeps
 *       only the stateless `mcpManagement` control plane and reaches the data
 *       plane over a service binding.
 */
const WORKER_DEPLOYMENT_ROUTES = apiRouteCapabilitySet([
  'agentHooks',
  'traces',
  'modelPricing',
  'dashboards',
  'telemetry',
  'gatewayManagement',
  'workspace',
  'diagnostics',
  'rules',
  'playground',
  'mcpManagement',
  'webhooks',
] as const);
const WORKER_DEPLOYMENT_REQUIRED_ROUTES = [
  'traces',
  'modelPricing',
  'dashboards',
  'telemetry',
  'gatewayManagement',
  'workspace',
] as const;

export const createWorkerDeployment: ApiDeploymentFactory = (input: ApiDeploymentInput): Hono => {
  rejectUnsupportedRoutes(input.routes, WORKER_DEPLOYMENT_ROUTES, 'the worker deployment');
  requireRoutes(input.routes, WORKER_DEPLOYMENT_REQUIRED_ROUTES, 'the worker deployment');
  const app = createBaseApp(input.base);
  if (input.routes.agentHooks)
    app.route('/', createAgentHookGuardrailEvaluationRoutes(input.routes.agentHooks));
  app.route('/', createWorkspaceDeploymentRoutes(input.routes));
  return app;
};
