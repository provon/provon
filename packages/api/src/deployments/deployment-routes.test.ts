import { describe, expect, it } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import type { ApiRouteModules } from './route-modules.js';
import { createNodeDeployment } from './node.js';
import { createWorkerDeployment } from './worker.js';
import { createGatewayDeployment } from './gateway.js';
import { createOtlpDeployment } from './otlp.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const authResolver = new SingleTenantAuthResolver({
  organizationId: TEST_ORGANIZATION_ID,
  projectId: TEST_PROJECT_ID,
});

/**
 * What each of the four deployments in this directory actually serves.
 *
 * Node and Worker select from `ApiRouteModules`, so most of these cases
 * compare the two: a module belonging to one and not the other is the whole
 * point of having two deployments, and that is not assertable from either file
 * alone. Gateway and OTLP are separate Workers that compose their own runtime,
 * so they are covered by what they mount and what they refuse to start
 * without.
 */
describe('API deployment routes', () => {
  it('uses mounted Hono routes as the route inventory', () => {
    const app = createWorkerDeployment({ routes: workerRoutes() });
    const inventory = routeInventory(app);

    expect(inventory).toContain('GET /healthz');
    expect(inventory).toContain('GET /v1/traces');
    expect(inventory).toContain('GET /v1/projects/:projectId/traces');
    expect(inventory).toContain('GET /v1/projects/:projectId/traces/:traceId');
    expect(inventory).not.toContain('GET /v1/projects/:projectId/traces/:traceId/overview');
    expect(inventory).toContain('GET /v1/projects/:projectId/observed-users');
    expect(inventory).toContain('GET /v1/projects/:projectId/observed-users/:userId');
    expect(inventory).toContain('GET /v1/projects/:projectId/gateway/providers');
    expect(inventory).not.toContain('ALL /gateway/v1/*');
    expect(inventory).toContain('GET /v1/projects/:projectId/dashboard-overview');
    expect(inventory).toContain('POST /v1/projects/:projectId/dashboard-queries');
    expect(inventory).toContain('PUT /v1/projects/:projectId/default-dashboard');
    expect(inventory).not.toContain('POST /v1/projects/:projectId/dashboard/stream');
    expect(inventory).toContain('PATCH /v1/projects/:projectId/model-prices/:modelPriceId');
    expect(inventory).toContain('GET /v1/projects/:projectId/model-price-matches');
    expect(inventory).toContain('POST /v1/workspace/provision');
    expect(inventory).toContain('POST /v1/projects/:projectId/api-keys/:keyId/usage-policies');
    expect(inventory).toContain(
      'PATCH /v1/projects/:projectId/api-keys/:keyId/usage-policies/:policyId',
    );
    expect(inventory).toContain(
      'DELETE /v1/projects/:projectId/api-keys/:keyId/usage-policies/:policyId',
    );
    expect(inventory).toContain('PUT /v1/projects/:projectId/integrations/:kind');
    expect(inventory).toContain('PATCH /v1/projects/:projectId/integrations/:kind');
    expect(inventory).toContain('DELETE /v1/projects/:projectId/integrations/:kind');
    expect(inventory).toContain('POST /v1/organizations/:organizationId/gateway/model-policies');
    expect(inventory).toContain('POST /v1/organizations/:organizationId/gateway/auto-router');
    expect(inventory).toContain('GET /v1/projects/:projectId/gateway/guardrails');
    expect(inventory).toContain('PUT /v1/projects/:projectId/gateway/guardrails');
    expect(inventory).toContain('GET /v1/organizations/:organizationId/gateway/guardrails');
    expect(inventory).toContain('POST /v1/organizations/:organizationId/gateway/observability');
    expect(inventory).toContain('POST /v1/organizations/:organizationId/gateway/pause');
    expect(inventory).toContain('POST /v1/organizations/:organizationId/gateway/resume');
    expect(inventory).toContain('GET /v1/organizations/:organizationId/api-keys');
    expect(inventory).toContain('POST /v1/organizations/:organizationId/api-keys');
    expect(inventory).toContain('POST /v1/guard');
    expect(inventory).toContain('POST /v1/projects/:projectId/guard');
    expect(inventory.some((route) => /\/:id(?:\/|$)/.test(route))).toBe(false);
    expect(new Set(inventory).size).toBe(inventory.length);
  });

  it('keeps OTLP ingest out of the worker deployment', () => {
    // On Cloudflare, ingest is a separate Worker built from
    // createOtlpDeployment, so the API Worker must not expose the endpoint.
    const node = routeInventory(createNodeDeployment({ routes: nodeRoutes() }));
    const worker = routeInventory(createWorkerDeployment({ routes: workerRoutes() }));

    expect(node).toContain('POST /v1/traces');
    expect(worker).not.toContain('POST /v1/traces');
    expect(worker).toContain('GET /v1/traces');
  });

  it('rejects OTLP rather than silently dropping it from the worker', () => {
    expect(() =>
      createWorkerDeployment({
        routes: {
          ...workerRoutes(),
          otlp: { authResolver, blobStore: {} as never, ingestQueue: {} as never },
        },
      }),
    ).toThrow('does not support the "otlp" route module');
  });

  it('serves the remote Gateway proxy only from the Node deployment', () => {
    const node = routeInventory(createNodeDeployment({ routes: nodeRoutes() }));
    const worker = routeInventory(createWorkerDeployment({ routes: workerRoutes() }));

    expect(node).toContain('ALL /gateway/v1/*');
    expect(worker).not.toContain('ALL /gateway/v1/*');
  });

  it('mounts playground routes in both Node and worker compositions', () => {
    const node = routeInventory(createNodeDeployment({ routes: nodeRoutes() }));
    const worker = routeInventory(createWorkerDeployment({ routes: workerRoutes() }));

    expect(node).toContain('GET /v1/projects/:projectId/playgrounds');
    expect(worker).toContain('GET /v1/projects/:projectId/playgrounds');
  });

  it('fails fast instead of silently omitting required modules', () => {
    expect(() => createWorkerDeployment({ routes: {} })).toThrow(
      'requires the "traces" route module',
    );
  });

  it('serves only the proxy from the gateway deployment', () => {
    const gateway = routeInventory(createGatewayDeployment(gatewayOptions()).app);

    expect(gateway).toContain('ALL /gateway/v1/*');
    expect(gateway).toContain('ALL /v1/chat/completions');
    // The gateway Worker is deployed on its own, so every path it answers must
    // be a proxy path. Anything under /v1/projects would be a second, separate
    // way into project data.
    expect(gateway.some((route) => route.includes('/v1/projects/'))).toBe(false);
    expect(gateway).not.toContain('POST /v1/workspace/provision');
    expect(gateway).not.toContain('POST /v1/traces');
  });

  it('refuses to start the gateway without an upstream resolver', () => {
    const options = gatewayOptions();
    expect(() =>
      createGatewayDeployment({
        ...options,
        adapters: {
          ...options.adapters,
          createGatewayUpstreamResolver: () => undefined as never,
        },
      }),
    ).toThrow('Gateway deployment requires an upstream resolver.');
  });

  it('serves only ingest from the OTLP deployment', () => {
    const otlp = routeInventory(createOtlpDeployment(otlpOptions()).app);

    expect(otlp).toContain('POST /v1/traces');
    // This is the endpoint the worker deployment deliberately omits; it must
    // exist here, or ingest is served by nothing.
    expect(otlp).not.toContain('GET /v1/projects/:projectId/traces');
    expect(otlp).not.toContain('ALL /gateway/v1/*');
  });

  it('refuses to start OTLP without its storage dependencies', () => {
    const { blobStore: _blobStore, ...withoutBlobStore } = otlpOptions();
    expect(() => createOtlpDeployment(withoutBlobStore)).toThrow(
      'OTLP deployment requires blob storage',
    );

    const options = otlpOptions();
    expect(() =>
      createOtlpDeployment({
        ...options,
        adapters: { ...options.adapters, createIngestQueue: () => undefined },
      }),
    ).toThrow('OTLP deployment requires an ingest queue');
  });
});

function gatewayOptions() {
  return {
    deploymentTarget: 'test',
    config: { version: 'test' },
    metaDb: {} as never,
    adapters: {
      createGatewayUpstreamResolver: () => ({}) as never,
    },
  };
}

function otlpOptions() {
  return {
    deploymentTarget: 'test',
    config: { version: 'test', maxBodyBytes: 1024 },
    metaDb: {} as never,
    metaSql: {} as never,
    blobStore: {} as never,
    adapters: {
      createObservabilityServices: () => ({}) as never,
      createIngestQueue: () => ({}) as never,
    },
  };
}

/**
 * Every module the Cloudflare Worker deployment mounts. No `otlp`: ingest is a
 * separate Worker there, and this deployment rejects the module outright.
 */
function workerRoutes(): ApiRouteModules {
  return {
    guard: { authResolver },
    traces: {
      authResolver,
      traceStore: {} as never,
      summaryQueryService: {} as never,
    },
    modelPricing: { authResolver },
    dashboards: {
      authResolver,
      store: {} as never,
      queryService: {} as never,
    },
    telemetry: {
      authResolver,
      logStore: {} as never,
      metricStore: {} as never,
    },
    gatewayManagement: {
      authResolver,
    },
    workspace: {
      authResolver,
      store: {} as never,
      sessionServices: {} as never,
    },
    playground: {
      authResolver,
      executionClient: {} as never,
      playgroundStore: {} as never,
    },
  };
}

/** The Worker set plus everything only a long-lived Node process can serve. */
function nodeRoutes(): ApiRouteModules {
  return {
    ...workerRoutes(),
    otlp: {
      authResolver,
      blobStore: {} as never,
      ingestQueue: {} as never,
    },
    gatewayProxy: {
      authResolver,
      upstreamResolver: {} as never,
    },
  };
}

function routeInventory(app: { routes: { method: string; path: string }[] }): string[] {
  return app.routes
    .filter(({ method, path }) => !(method === 'ALL' && path === '/*'))
    .map(({ method, path }) => `${method} ${path}`);
}
