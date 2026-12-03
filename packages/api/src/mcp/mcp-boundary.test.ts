import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import { describe, expect, it } from 'vitest';
import type { ApiRouteModules } from '../deployments/route-modules.js';
import { createMcpDeployment } from '../deployments/mcp.js';
import { createNodeDeployment } from '../deployments/node.js';
import { createWorkerDeployment } from '../deployments/worker.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const authResolver = new SingleTenantAuthResolver({
  organizationId: TEST_ORGANIZATION_ID,
  projectId: TEST_PROJECT_ID,
});

/** Minimal modules every Worker deployment requires. */
function workerRequiredRoutes(extra: Partial<ApiRouteModules> = {}): ApiRouteModules {
  return {
    traces: { authResolver, traceStore: {} as never, summaryQueryService: {} as never },
    modelPricing: { authResolver },
    dashboards: { authResolver, store: {} as never, queryService: {} as never },
    telemetry: { authResolver, logStore: {} as never, metricStore: {} as never },
    gatewayManagement: { authResolver },
    workspace: { authResolver, store: {} as never, sessionServices: {} as never },
    ...extra,
  };
}

function inventory(app: { routes: { method: string; path: string }[] }): string[] {
  return app.routes
    .filter(({ method, path }) => !(method === 'ALL' && path === '/*'))
    .map(({ method, path }) => `${method} ${path}`);
}

describe('MCP Node/Worker boundary', () => {
  it('Worker mounts the project-scoped mcpManagement routes', () => {
    const worker = inventory(
      createWorkerDeployment({
        routes: workerRequiredRoutes({
          mcpManagement: { authResolver, service: {} as never },
        }),
      }),
    );
    expect(worker).toContain('GET /v1/projects/:projectId/mcp/servers');
    expect(worker).toContain('POST /v1/projects/:projectId/mcp/policies');
  });

  it('Worker rejects the mcpProxy data-plane module (it belongs to the MCP Worker)', () => {
    expect(() =>
      createWorkerDeployment({
        routes: workerRequiredRoutes({
          mcpManagement: { authResolver, service: {} as never },
          mcpProxy: { authResolver, toolGateway: {} as never },
        }),
      }),
    ).toThrow('does not support the "mcpProxy" route module');
  });

  it('MCP Worker mounts the mcpProxy streamable-HTTP tool gateway', () => {
    const mcp = createMcpDeployment({
      deploymentTarget: 'cloudflare-worker',
      config: { version: 'test' },
      authResolver,
      toolGateway: {} as never,
    });
    expect(inventory(mcp.app)).toContain('ALL /v1');
  });

  it('Worker still rejects long-lived process modules (gatewayProxy)', () => {
    expect(() =>
      createWorkerDeployment({
        routes: workerRequiredRoutes({
          gatewayProxy: { authResolver, upstreamResolver: {} as never },
        }),
      }),
    ).toThrow('does not support the "gatewayProxy" route module');
  });

  it('Node mounts both mcpManagement and the mcpProxy tool gateway', () => {
    const node = inventory(
      createNodeDeployment({
        routes: {
          ...workerRequiredRoutes(),
          otlp: {
            authResolver,
            blobStore: {} as never,
            ingestQueue: {} as never,
            maxBodyBytes: 1024,
          },
          gatewayProxy: { authResolver, upstreamResolver: {} as never },
          mcpManagement: { authResolver, service: {} as never },
          mcpProxy: { authResolver, toolGateway: {} as never },
        },
      }),
    );
    expect(node).toContain('GET /v1/projects/:projectId/mcp/servers');
    expect(node).toContain('ALL /mcp/v1');
  });
});
