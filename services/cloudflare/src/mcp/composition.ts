import { createDrizzleGatewayToolCheckSettingsStore } from '@provon/meta-store/gateway/tool-check-settings';
import { createGuardrailToolCheckPolicySource } from '@provon/api/mcp/tool-check-settings';
import { CloudflareGatewayRuntimeClient } from '../platform/gateway-client.js';
import { createMcpDeployment } from '@provon/api/deployments/mcp';
import type { ApiRuntime } from '@provon/api/http/hono/runtime';
import { createMcpStores } from '@provon/api/mcp/mcp-stores';
import { parseWorkbenchOrigins } from '@provon/api/auth/workbench-origins';
import { createMcpGuardrail } from '@provon/mcp/guardrail';
import { createHostedToolRegistry, registerBuiltInHostedTools } from '@provon/mcp/hosted';
import { DrizzleProjectApiKeyAuthResolver } from '@provon/meta-store/auth/project-api-key-auth-resolver';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { ProjectApiKeyRequestResolver } from '@provon/api/auth/project-api-key-request-resolver';
import { CloudflareDurableObjectActorNamespace } from '../platform/durable-object-actor.js';
import { backendStringEnv, resolveAuthSecret } from '../platform/auth/auth-secret.js';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import type { McpEnv } from '../env.js';
import {
  createMcpRuntimeStateClient,
  createWorkerMcpConnectionPool,
  createWorkerMcpToolGateway,
  type McpRuntimeStateOp,
  type McpRuntimeStateResult,
  type WorkerMcpConnectionPool,
} from '../platform/mcp/index.js';
import type { McpToolGateway } from '@provon/api/mcp/tool-gateway';

export interface McpWorkerRuntime {
  deployment: ApiRuntime;
  pool: WorkerMcpConnectionPool;
  toolGateway: McpToolGateway;
}

const mcpRuntimes = new WeakMap<McpEnv, McpWorkerRuntime>();

/**
 * The MCP Worker hosts the full data plane: the streamable-HTTP ingress
 * (`/v1` on the `mcp.*` subdomain), the fetch-based HTTP + OpenAPI egress,
 * hosted tools, and the project-keyed runtime-state Durable Object. The API
 * Worker keeps only the stateless control-plane CRUD and reaches this Worker
 * over a service binding.
 */
export function getMcpWorkerRuntime(env: McpEnv): McpWorkerRuntime {
  const cached = mcpRuntimes.get(env);
  if (cached) return cached;

  const metaDb = createWorkerMetaDb(env);
  const authResolver = new ProjectApiKeyRequestResolver(
    new DrizzleProjectApiKeyAuthResolver(metaDb as MetaDb),
  );
  const credentialSecretKey = resolveAuthSecret(backendStringEnv(env));
  const mcpStores = createMcpStores({ metaDb, credentialSecretKey });
  const mcpPool = createWorkerMcpConnectionPool();
  const mcpGuardrail = createMcpGuardrail();
  const mcpHostedRegistry = createHostedToolRegistry();
  registerBuiltInHostedTools(mcpHostedRegistry);

  const mcpStateActor = new CloudflareDurableObjectActorNamespace<
    McpRuntimeStateOp,
    McpRuntimeStateResult
  >(env.PROVON_MCP_RUNTIME_STATE, 'mcp-runtime-state');
  const mcpRuntimeState = createMcpRuntimeStateClient({
    dispatch: (key, op) => mcpStateActor.dispatch(key, op),
  });

  const mcpToolGateway = createWorkerMcpToolGateway({
    ...mcpStores,
    pool: mcpPool,
    hostedRegistry: mcpHostedRegistry,
    guardrail: mcpGuardrail,
    toolCheckSettings: createGuardrailToolCheckPolicySource(
      createDrizzleGatewayToolCheckSettingsStore({ db: metaDb }),
    ),
    toolCheckModelClient: () =>
      env.PROVON_GATEWAY_RUNTIME
        ? new CloudflareGatewayRuntimeClient(env.PROVON_GATEWAY_RUNTIME)
        : undefined,
    runtimeState: mcpRuntimeState,
  });

  const mcpPublicOrigins = parseWorkbenchOrigins(env.PROVON_MCP_PUBLIC_ORIGINS);
  const browserOrigins = parseWorkbenchOrigins(env.PROVON_WORKBENCH_ORIGINS);
  // The MCP SDK's Host and Origin validators both compare hostnames (port
  // agnostic), not full origins, so the allowlist is the union of ingress hosts
  // (public origins) and browser callers (the Workbench).
  const allowedHosts = [
    ...new Set([...mcpPublicOrigins, ...browserOrigins].map((origin) => new URL(origin).hostname)),
  ];

  const deployment = createMcpDeployment({
    deploymentTarget: 'worker',
    config: { version: env.PROVON_VERSION },
    authResolver,
    toolGateway: mcpToolGateway,
    ...(allowedHosts.length > 0 ? { allowedHosts, allowedOrigins: allowedHosts } : {}),
  });
  const runtime = { deployment, pool: mcpPool, toolGateway: mcpToolGateway };
  mcpRuntimes.set(env, runtime);
  return runtime;
}

/** The inbound HTTP app served by the MCP Worker. */
export function getMcpRuntime(env: McpEnv): ApiRuntime {
  return getMcpWorkerRuntime(env).deployment;
}
