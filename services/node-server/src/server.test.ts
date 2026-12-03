import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { authBackendPath } from '@provon/auth/paths';
import { createNodeDeployment } from '@provon/api/deployments/node';
import { createNodeServer, type StartedServer } from './server.js';

const TEST_PROJECT_ID = 'protest';

// Smoke test for the self-hosted Node server — boots the real composition
// against a fresh file-mode libSQL DB and asserts the public HTTP API
// (healthz, evaluation policies) is live.
describe('services/node-server createNodeServer', () => {
  let server: StartedServer;
  let workdir: string;
  let originalTelemetryDbUrl: string | undefined;
  let originalRetentionInterval: string | undefined;
  let originalAuthSecret: string | undefined;
  let originalProvonAuthTrustHost: string | undefined;
  let originalAuthTrustHost: string | undefined;
  let originalWorkbenchOrigins: string | undefined;

  beforeAll(async () => {
    originalTelemetryDbUrl = process.env.PROVON_TELEMETRY_DB_URL;
    originalRetentionInterval = process.env.PROVON_DATA_RETENTION_INTERVAL_MS;
    originalAuthSecret = process.env.PROVON_AUTH_SECRET;
    originalProvonAuthTrustHost = process.env.PROVON_AUTH_TRUST_HOST;
    originalAuthTrustHost = process.env.AUTH_TRUST_HOST;
    originalWorkbenchOrigins = process.env.PROVON_WORKBENCH_ORIGINS;
    process.env.PROVON_DATA_RETENTION_INTERVAL_MS = '0';
    process.env.PROVON_AUTH_SECRET = 'node-server-test-secret';
    process.env.PROVON_WORKBENCH_ORIGINS = 'http://127.0.0.1:3000';
    delete process.env.PROVON_AUTH_TRUST_HOST;
    delete process.env.AUTH_TRUST_HOST;
    workdir = mkdtempSync(join(tmpdir(), 'provon-node-server-'));
    process.env.PROVON_TELEMETRY_DB_URL = `duckdb:${join(workdir, 'telemetry.duckdb')}`;
    // Reserve an OS-assigned ephemeral port: random ranges can collide with the
    // parallel boot suite or other concurrent processes and surface as an
    // intermittent EADDRINUSE listen failure (see findAvailablePort below).
    const port = await findAvailablePort('127.0.0.1');
    server = await createNodeServer({
      port,
      host: '127.0.0.1',
      dbUrl: `libsql:${join(workdir, 'meta.db')}`,
      meteringDbUrl: `libsql:${join(workdir, 'metering.db')}`,
      blobDir: join(workdir, 'blobs'),
      version: 'test',
      deploymentTarget: 'node-server',
      development: true,
      productModules: {
        organizationManagement: true,
        apiAppFactory: createNodeDeployment,
      },
    });
  });

  afterAll(async () => {
    try {
      if (server) {
        await server.close();
      }
    } finally {
      restoreServerEnv();
      rmSync(workdir, { recursive: true, force: true });
    }
  });

  function restoreServerEnv(): void {
    if (originalTelemetryDbUrl !== undefined) {
      process.env.PROVON_TELEMETRY_DB_URL = originalTelemetryDbUrl;
    } else {
      delete process.env.PROVON_TELEMETRY_DB_URL;
    }
    if (originalRetentionInterval !== undefined) {
      process.env.PROVON_DATA_RETENTION_INTERVAL_MS = originalRetentionInterval;
    } else {
      delete process.env.PROVON_DATA_RETENTION_INTERVAL_MS;
    }
    if (originalAuthSecret !== undefined) {
      process.env.PROVON_AUTH_SECRET = originalAuthSecret;
    } else {
      delete process.env.PROVON_AUTH_SECRET;
    }
    if (originalProvonAuthTrustHost !== undefined) {
      process.env.PROVON_AUTH_TRUST_HOST = originalProvonAuthTrustHost;
    } else {
      delete process.env.PROVON_AUTH_TRUST_HOST;
    }
    if (originalAuthTrustHost !== undefined) {
      process.env.AUTH_TRUST_HOST = originalAuthTrustHost;
    } else {
      delete process.env.AUTH_TRUST_HOST;
    }
    if (originalWorkbenchOrigins !== undefined) {
      process.env.PROVON_WORKBENCH_ORIGINS = originalWorkbenchOrigins;
    } else {
      delete process.env.PROVON_WORKBENCH_ORIGINS;
    }
  }

  it('boots and serves /healthz', async () => {
    const res = await fetch(`${server.url}/healthz`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; deploymentTarget: string };
    expect(body.status).toBe('ok');
    expect(body.deploymentTarget).toBe('node-server');
  });

  it('runs without a Workbench handler for API-only development', async () => {
    const res = await fetch(`${server.url}/metrics`);
    expect(res.status).toBe(404);
  });

  it('routes /v1 requests directly to the core API on the same port', async () => {
    const res = await fetch(`${server.url}/v1/projects/${TEST_PROJECT_ID}/traces`);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('UNAUTHORIZED');
  });

  it('serves identity and browser protocol routes from the same Hono app', async () => {
    const session = await fetch(`${server.url}/_workspace/session`);
    expect(session.status).toBe(200);
    await expect(session.json()).resolves.toBeNull();

    const grant = await fetch(`${server.url}/v1/auth/user-access/authorize`, {
      redirect: 'manual',
    });
    expect(grant.status).toBe(303);
    expect(grant.headers.get('location')).toContain('/login?callbackUrl=');
  });

  it('allows credentialed requests from the configured Workbench origin', async () => {
    const response = await fetch(`${server.url}/_workspace/session`, {
      headers: { origin: 'http://127.0.0.1:3000' },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:3000');
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('accepts same-origin credential sign-in posts without tripping cross-site protection', async () => {
    const csrf = await loadCsrfToken(server.url);
    const res = await fetch(`${server.url}${authBackendPath('callback/credentials')}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-auth-return-redirect': '1',
        origin: server.url,
        cookie: csrf.cookie,
      },
      body: new URLSearchParams({
        email: 'missing@provon.local',
        password: 'wrong',
        callbackUrl: '/',
        csrfToken: csrf.token,
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');

    const body = (await res.json()) as { url: string };
    expect(body.url).toContain('/login?error=CredentialsSignin');
  });

  it('accepts localhost credential sign-in posts when the server binds 127.0.0.1', async () => {
    const localhostUrl = server.url.replace('127.0.0.1', 'localhost');
    const csrf = await loadCsrfToken(localhostUrl);
    const res = await fetch(`${localhostUrl}${authBackendPath('callback/credentials')}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-auth-return-redirect': '1',
        origin: localhostUrl,
        cookie: csrf.cookie,
      },
      body: new URLSearchParams({
        email: 'missing@provon.local',
        password: 'wrong',
        callbackUrl: '/',
        csrfToken: csrf.token,
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');

    const body = (await res.json()) as { url: string };
    expect(body.url).toContain('/login?error=CredentialsSignin');
  });
});

async function loadCsrfToken(baseUrl: string): Promise<{ token: string; cookie: string }> {
  const response = await fetch(`${baseUrl}${authBackendPath('csrf')}`);
  expect(response.status).toBe(200);
  const data = (await response.json()) as { csrfToken?: string };
  if (!data.csrfToken) throw new Error('AuthJS did not return a CSRF token');
  const cookie = csrfCookieHeader(response);
  if (!cookie) throw new Error('AuthJS did not return a CSRF cookie');
  return { token: data.csrfToken, cookie };
}

function csrfCookieHeader(response: Response): string {
  const setCookie = response.headers.get('set-cookie') ?? '';
  const csrfCookie = setCookie
    .split(/,(?=\s*(?:__Host-|__Secure-)?authjs\.csrf-token=)/)
    .find((cookie) => /^(?:__Host-|__Secure-)?authjs\.csrf-token=/.test(cookie.trim()));
  return csrfCookie?.trim().split(';')[0] ?? '';
}

/**
 * Ask the OS for a free ephemeral port instead of sampling a fixed random
 * range. Vitest runs boot suites concurrently and other package tests/builds
 * may share the host; a sampled port can already be held by another socket,
 * which surfaces as an intermittent listen EADDRINUSE failure.
 */
async function findAvailablePort(host: string): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, host, () => {
      probe.off('error', reject);
      resolve();
    });
  });

  const address = probe.address();
  if (typeof address !== 'object' || address === null) {
    throw new Error('Expected the port probe to allocate a TCP port');
  }

  await new Promise<void>((resolve, reject) => {
    probe.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });

  return (address as AddressInfo).port;
}
