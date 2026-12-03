import { describe, expect, it } from 'vitest';
import type { GatewayRuntimeBinding } from '@provon/api/gateway/runtime/internal-api';
import {
  createCloudflareApiHostRuntime,
  type DiagnosticsCoordinatorNamespace,
} from './cloudflare-api-host-runtime.js';
import { createWorkerAuthResolver } from './runtime-adapters.js';

const telemetryBackend = {
  kind: 'cloudflare-basin-sql' as const,
  accountId: 'account',
  bucketName: 'bucket',
  namespace: 'default',
  apiToken: 'token',
  spansTable: 'spans',
  logsTable: 'logs',
  metricsTable: 'metrics',
};

describe('createCloudflareApiHostRuntime binding guards', () => {
  it('requires the metadata D1 binding before assembling the neutral host', () => {
    expect(() =>
      createCloudflareApiHostRuntime(
        { PROVON_AUTH_SECRET: 'secret' },
        { telemetryBackend, requireControlBindings: false },
      ),
    ).toThrow('Missing required binding: PROVON_META_DB');
  });

  it('requires the Basin SQL telemetry configuration when no override is supplied', () => {
    expect(() => createCloudflareApiHostRuntime({ PROVON_AUTH_SECRET: 'secret' })).toThrow(
      'PROVON_BASIN_SQL_ACCOUNT_ID/PROVON_BASIN_SQL_BUCKET/PROVON_BASIN_SQL_TOKEN',
    );
  });

  it('requires the telemetry warehouse writer under production control bindings', () => {
    expect(() =>
      createCloudflareApiHostRuntime(
        {
          PROVON_AUTH_SECRET: 'secret',
          PROVON_META_DB: {} as D1Database,
          PROVON_METERING_DB: {} as D1Database,
          PROVON_GATEWAY_RUNTIME: {
            fetch: async () => new Response(),
          } satisfies GatewayRuntimeBinding,
          PROVON_DIAGNOSTICS_COORDINATOR: {
            getByName: () => ({
              schedule: async () => ({ scheduled: true }),
              status: async () => null,
              claim: async () => ({ state: 'busy' }),
              renew: async () => true,
              complete: async () => undefined,
              fail: async () => ({ retrying: false, delaySeconds: 0 }),
            }),
          } satisfies DiagnosticsCoordinatorNamespace,
        },
        { telemetryBackend, requireControlBindings: true },
      ),
    ).toThrow('Missing required binding: PROVON_TELEMETRY_WAREHOUSE_EXECUTOR');
  });

  it('requires authentication configuration before host assembly', () => {
    expect(() => createCloudflareApiHostRuntime({})).toThrow(
      'Missing required config: PROVON_AUTH_SECRET',
    );
  });

  it('does not fabricate an auth resolver when the metadata D1 binding is absent', () => {
    expect(createWorkerAuthResolver({})).toBeUndefined();
  });

  it('builds the metadata-backed auth resolver from the bound D1 without executing a query', () => {
    const resolver = createWorkerAuthResolver({
      PROVON_AUTH_SECRET: 'test-secret',
      PROVON_META_DB: {} as D1Database,
    });
    expect(resolver).toBeDefined();
  });
});

function fullControlEnv() {
  return {
    PROVON_AUTH_SECRET: 'test-secret',
    PROVON_META_DB: {} as D1Database,
    PROVON_METERING_DB: {} as D1Database,
    PROVON_GATEWAY_RUNTIME: {
      fetch: async () => new Response(),
    } satisfies GatewayRuntimeBinding,
    PROVON_DIAGNOSTICS_COORDINATOR: {
      getByName: () => ({
        schedule: async () => ({ scheduled: true }),
        status: async () => null,
        claim: async () => ({ state: 'busy' }),
        renew: async () => true,
        complete: async () => undefined,
        fail: async () => ({ retrying: false, delaySeconds: 0 }),
      }),
    } satisfies DiagnosticsCoordinatorNamespace,
  };
}

class StubRateLimit implements RateLimit {
  async limit(): Promise<RateLimitOutcome> {
    return { success: true };
  }
}

class StubSendEmail implements SendEmail {
  send(message: EmailMessage): Promise<EmailSendResult>;
  send(builder: EmailMessageBuilder): Promise<EmailSendResult>;
  async send(): Promise<EmailSendResult> {
    return { messageId: 'stub-message-id' };
  }
}

const stubRateLimit = new StubRateLimit();
const stubSendEmail = new StubSendEmail();

describe('createCloudflareApiHostRuntime Playground assembly', () => {
  it('mounts Playground routes through the MCP binding without mounting the MCP data plane', () => {
    const host = createCloudflareApiHostRuntime(
      {
        ...fullControlEnv(),
        PROVON_MCP: { fetch: async () => Response.json([]) },
      },
      { telemetryBackend, telemetryWriteExecutor: {} },
    );
    const routes = host.app.routes.map((route) => `${route.method} ${route.path}`);
    expect(routes).toContain('GET /v1/projects/:projectId/playgrounds');
    expect(routes).toContain('POST /v1/projects/:projectId/playgrounds/instant-executions');
    expect(routes).toContain('GET /v1/projects/:projectId/playgrounds/:playgroundId/tools');
    expect(routes.some((route) => route.includes('/mcp/v1'))).toBe(false);
  });
});

describe('createCloudflareApiHostRuntime required authentication bindings', () => {
  it('fails fast when the required RateLimit pair is absent under requireAuthBindings', () => {
    expect(() =>
      createCloudflareApiHostRuntime(fullControlEnv(), {
        telemetryBackend,
        telemetryWriteExecutor: {},
        requireControlBindings: true,
        requireAuthBindings: true,
      }),
    ).toThrow(
      'Missing required binding: PROVON_AUTH_IDENTITY_RATE_LIMITER/PROVON_AUTH_CLIENT_RATE_LIMITER',
    );
  });

  it('fails fast when no real email channel exists under requireAuthBindings', () => {
    expect(() =>
      createCloudflareApiHostRuntime(
        {
          ...fullControlEnv(),
          PROVON_AUTH_IDENTITY_RATE_LIMITER: stubRateLimit,
          PROVON_AUTH_CLIENT_RATE_LIMITER: stubRateLimit,
        },
        {
          telemetryBackend,
          telemetryWriteExecutor: {},
          requireControlBindings: true,
          requireAuthBindings: true,
        },
      ),
    ).toThrow('Missing required binding: PROVON_SEND_EMAIL or PROVON_AUTH_EMAIL_WEBHOOK_URL');
  });

  it('assembles when the RateLimit pair and a PROVON_SEND_EMAIL binding are present', () => {
    const host = createCloudflareApiHostRuntime(
      {
        ...fullControlEnv(),
        PROVON_AUTH_IDENTITY_RATE_LIMITER: stubRateLimit,
        PROVON_AUTH_CLIENT_RATE_LIMITER: stubRateLimit,
        PROVON_SEND_EMAIL: stubSendEmail,
      },
      {
        telemetryBackend,
        telemetryWriteExecutor: {},
        requireControlBindings: true,
        requireAuthBindings: true,
      },
    );
    expect(host.app).toBeDefined();
  });

  it('keeps community/dev assembly usable without authentication bindings when the guard is off', () => {
    const host = createCloudflareApiHostRuntime(fullControlEnv(), {
      telemetryBackend,
      telemetryWriteExecutor: {},
      requireControlBindings: true,
    });
    expect(host.app).toBeDefined();
  });
});
