import type { Hono } from 'hono';
import type { CreateBaseAppOptions } from '../http/hono/app.js';
import type { DashboardRoutesOptions } from '../dashboards/routes.js';
import type { GatewayManagementRoutesOptions } from '../gateway/management/routes.js';
import type { GatewayServiceRoutesOptions } from '../gateway/proxy/service-routes.js';
import type { ModelPricingRoutesOptions } from '../model-pricing/routes.js';
import type { OtlpRouteOptions } from '../observability/otlp-route.js';
import type { PlaygroundRoutesOptions } from '../playground/routes.js';
import type { TelemetryRoutesOptions } from '../observability/telemetry/routes.js';
import type { TraceRoutesOptions } from '../observability/traces/routes.js';
import type { WorkspaceRoutesOptions } from './routes/workspace.js';
import type { ChecksRoutesOptions } from '../checks/routes.js';
import type { RulesRoutesOptions } from '../rules/routes.js';
import type { McpManagementRoutesOptions } from '../mcp/management/routes.js';
import type { McpProxyRoutesOptions } from '../mcp/proxy/routes.js';
import type { GuardRoutesOptions } from '../guard/guard-routes.js';
import type { MemoryRoutesOptions } from '../memory/memory-routes.js';
import type { QuestionRoutesOptions } from '../questions/routes.js';
import type { TaskRoutesOptions } from '../tasks/routes.js';
import type { InboxRoutesOptions } from '../inbox/routes.js';

/**
 * Route-module contracts shared by every deployable API composition.
 *
 * This module lives in the **composition layer**: it is allowed to depend on
 * every resource module, because it is the layer that assembles them. Resource
 * modules must never import from `bootstrap/` — doing so reintroduces the
 * module cycles that motivated splitting this out of `http/`.
 *
 * `http/` is the opposite: low-level HTTP primitives with no outgoing edges into
 * resource modules.
 */
export interface ApiRouteModules {
  guard?: GuardRoutesOptions;
  otlp?: OtlpRouteOptions;
  traces?: TraceRoutesOptions;
  modelPricing?: ModelPricingRoutesOptions;
  dashboards?: DashboardRoutesOptions;
  telemetry?: TelemetryRoutesOptions;
  gatewayManagement?: GatewayManagementRoutesOptions;
  gatewayProxy?: GatewayServiceRoutesOptions;
  workspace?: WorkspaceRoutesOptions;
  checks?: ChecksRoutesOptions;
  rules?: RulesRoutesOptions;
  playground?: PlaygroundRoutesOptions;
  /** Project-scoped MCP management routes. Mounted by both Node and Worker. */
  mcpManagement?: McpManagementRoutesOptions;
  /**
   * MCP streamable-HTTP tool gateway. Mounted by Node (with a long-lived
   * outbound pool) and by the Cloudflare Worker (stateless JSON-RPC, project-
   * keyed Durable Object for session ownership / version revalidation / rate
   * limiting, and a `fetch`-based HTTP + OpenAPI egress). The route module
   * itself is runtime-agnostic: it only sees the injected tool gateway.
   */
  mcpProxy?: McpProxyRoutesOptions;
  /** Project-scoped durable memories: retrieval, injection context, forgetting. */
  memory?: MemoryRoutesOptions;
  /** Project-scoped agent runtimes and dispatched tasks. */
  tasks?: TaskRoutesOptions;
  /** Project-scoped inbox: tasks that need the member, handling state and notifications. */
  inbox?: InboxRoutesOptions;
  /** Project-scoped questions agents ask their team, evidence-backed answers and overrides. */
  questions?: QuestionRoutesOptions;
}

export type ApiRouteCapability = keyof ApiRouteModules;
export type ApiRouteCapabilitySet = ReadonlySet<ApiRouteCapability>;

export function apiRouteCapabilitySet(
  capabilities: readonly ApiRouteCapability[],
): ApiRouteCapabilitySet {
  return new Set(capabilities);
}

export interface ApiDeploymentInput {
  base?: CreateBaseAppOptions;
  routes: ApiRouteModules;
}

export type ApiDeploymentFactory = (input: ApiDeploymentInput) => Hono;

export function rejectUnsupportedRoutes(
  routes: ApiRouteModules,
  supported: ApiRouteCapabilitySet,
  composition: string,
): void {
  for (const routeId of Object.keys(routes) as (keyof ApiRouteModules)[]) {
    if (routes[routeId] && !supported.has(routeId)) {
      throw new Error(`${composition} does not support the "${routeId}" route module`);
    }
  }
}

export function requireRoutes(
  routes: ApiRouteModules,
  required: readonly ApiRouteCapability[],
  composition: string,
): void {
  for (const routeId of required) {
    if (!routes[routeId]) {
      throw new Error(`${composition} requires the "${routeId}" route module`);
    }
  }
}
