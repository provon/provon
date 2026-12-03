import type { IntegrationDriverWorkerEnv } from './integration-driver-env.js';

type IntegrationServiceBinding = Pick<Fetcher, 'fetch'>;

interface ServiceEndpoint {
  readonly name: string;
  readonly prefix: string;
  readonly healthPath: string;
  readonly binding: (env: IntegrationDriverWorkerEnv) => IntegrationServiceBinding;
}

const SERVICE_ENDPOINTS: readonly ServiceEndpoint[] = [
  {
    name: 'api',
    prefix: '/api',
    healthPath: '/healthz',
    binding: (env) => env.PROVON_TEST_API,
  },
  {
    name: 'otlp',
    prefix: '/otel',
    healthPath: '/healthz',
    binding: (env) => env.PROVON_TEST_OTLP,
  },
  {
    name: 'gateway',
    prefix: '/gateway',
    healthPath: '/healthz',
    binding: (env) => env.PROVON_TEST_GATEWAY,
  },
  {
    name: 'mcp',
    prefix: '/mcp',
    healthPath: '/healthz',
    binding: (env) => env.PROVON_TEST_MCP,
  },
  {
    name: 'telemetry-pipeline',
    prefix: '/telemetry-pipeline',
    healthPath: '/healthz',
    binding: (env) => env.PROVON_TEST_TELEMETRY_PIPELINE,
  },
  {
    name: 'diagnostics',
    prefix: '/diagnostics',
    healthPath: '/healthz',
    binding: (env) => env.PROVON_TEST_DIAGNOSTICS,
  },
  {
    name: 'maintenance',
    prefix: '/maintenance',
    healthPath: '/healthz',
    binding: (env) => env.PROVON_TEST_MAINTENANCE,
  },
  {
    name: 'telemetry',
    prefix: '/warehouse',
    healthPath: '/health',
    binding: (env) => env.PROVON_TEST_TELEMETRY,
  },
];

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return stackHealth(env);

    const endpoint = SERVICE_ENDPOINTS.find(
      ({ prefix }) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`),
    );
    if (!endpoint) return new Response('Not found', { status: 404 });

    const pathname = url.pathname.slice(endpoint.prefix.length) || '/';
    const target = new URL(`https://${endpoint.name}.provon.internal${pathname}${url.search}`);
    return endpoint.binding(env).fetch(new Request(target, request));
  },
} satisfies ExportedHandler<IntegrationDriverWorkerEnv>;

async function stackHealth(env: IntegrationDriverWorkerEnv): Promise<Response> {
  const checks = await Promise.all(
    SERVICE_ENDPOINTS.map(async (endpoint) => {
      try {
        const response = await endpoint
          .binding(env)
          .fetch(`https://${endpoint.name}.provon.internal${endpoint.healthPath}`);
        return {
          name: endpoint.name,
          ok: response.ok,
          status: response.status,
        };
      } catch (error) {
        return {
          name: endpoint.name,
          ok: false,
          status: 0,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );
  const ok = checks.every((check) => check.ok);
  return Response.json({ ok, checks }, { status: ok ? 200 : 503 });
}
