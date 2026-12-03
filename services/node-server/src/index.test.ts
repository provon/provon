import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { authBackendPath } from '@provon/auth/paths';
import { startServer, type StartedServer } from './index.js';

const TEST_PROJECT_ID = 'protest';

const SERVER_ENV_KEYS = [
  'PROVON_DATA_RETENTION_INTERVAL_MS',
  'PROVON_AUTH_SECRET',
  'PROVON_AUTH_ORIGIN',
  'PROVON_AUTH_TRUST_HOST',
  'AUTH_TRUST_HOST',
  'PROVON_TRUST_PROXY_HEADERS',
  'PROTOCOL_HEADER',
  'HOST_HEADER',
  'PORT_HEADER',
] as const;

type ServerEnvKey = (typeof SERVER_ENV_KEYS)[number];
type EnvSnapshot = Map<ServerEnvKey, string | undefined>;

// Smoke test for the Node self-host entrypoint — boots the real server
// against a fresh file-mode libSQL DB and asserts the public HTTP API
// (healthz, traces) is live.
describe('services/node-server startServer', () => {
  let server: StartedServer | undefined;
  let workdir: string | undefined;
  let originalEnv: EnvSnapshot | undefined;

  beforeAll(async () => {
    originalEnv = snapshotEnv(SERVER_ENV_KEYS);
    process.env.PROVON_DATA_RETENTION_INTERVAL_MS = '0';
    process.env.PROVON_AUTH_SECRET = 'node-server-test-secret';
    process.env.PROVON_AUTH_ORIGIN = 'http://127.0.0.1:3000';
    delete process.env.PROVON_AUTH_TRUST_HOST;
    delete process.env.AUTH_TRUST_HOST;
    delete process.env.PROVON_TRUST_PROXY_HEADERS;
    workdir = mkdtempSync(join(tmpdir(), 'provon-node-server-'));
    const host = '127.0.0.1';
    const port = await findAvailablePort(host);
    server = await startServer({
      port,
      host,
      dbUrl: `libsql:${join(workdir, 'meta.db')}`,
      meteringDbUrl: `libsql:${join(workdir, 'metering.db')}`,
      telemetryDbUrl: `duckdb:${join(workdir, 'telemetry.duckdb')}`,
      version: 'test',
    });
  });

  afterAll(async () => {
    try {
      if (server) {
        await server.close();
      }
    } finally {
      if (originalEnv) {
        restoreEnv(originalEnv);
      }
      if (workdir) {
        rmSync(workdir, { recursive: true, force: true });
      }
    }
  });

  it('boots and serves /healthz', async () => {
    const started = getStartedServer();
    const res = await fetch(`${started.url}/healthz`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; deploymentTarget: string };
    expect(body.status).toBe('ok');
    expect(body.deploymentTarget).toBe('node-server');
  });

  it('serves the Workbench UI from the same port', async () => {
    const started = getStartedServer();
    const res = await fetch(`${started.url}/projects/${TEST_PROJECT_ID}/dashboard`, {
      redirect: 'manual',
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain('/login');
  });

  it('routes /v1 requests directly to the core API on the same port', async () => {
    const started = getStartedServer();
    const res = await fetch(`${started.url}/v1/projects/${TEST_PROJECT_ID}/traces`);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('UNAUTHORIZED');
  });

  it('redirects unauthenticated CLI authorization requests to sign-in', async () => {
    const started = getStartedServer();
    const grantUrl = new URL('/v1/auth/user-access/authorize', started.url);
    grantUrl.searchParams.set('redirect_uri', 'http://127.0.0.1:9999/callback');
    grantUrl.searchParams.set('state', 'abcdefghijklmnop');
    grantUrl.searchParams.set('client_id', 'provon-cli');

    const res = await fetch(grantUrl, { redirect: 'manual' });

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain('/login?callbackUrl=');
  });

  it('accepts same-origin credential sign-in posts without tripping cross-site protection', async () => {
    const started = getStartedServer();
    const csrf = await loadCsrfToken(started.url);
    const res = await fetch(`${started.url}${authBackendPath('callback/credentials')}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-auth-return-redirect': '1',
        origin: started.url,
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
    const started = getStartedServer();
    const localhostUrl = started.url.replace('127.0.0.1', 'localhost');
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

  it('ignores a forged forwarded host for Workbench redirects by default', async () => {
    const started = getStartedServer();
    const res = await fetch(`${started.url}/projects/${TEST_PROJECT_ID}/dashboard`, {
      redirect: 'manual',
      headers: {
        'x-forwarded-host': 'attacker.example',
        'x-forwarded-proto': 'https',
      },
    });

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain(`${started.url}/login?callbackUrl=%2Fprojects`);
    expect(res.headers.get('location')).not.toContain('attacker.example');
  });

  it('requires email verification after registration', async () => {
    const started = getStartedServer();
    const email = `new-user-${Date.now()}@provon.local`;
    const registration = await fetch(`${started.url}/v1/auth/registrations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: started.url,
      },
      body: JSON.stringify({
        email,
        password: 'password123',
      }),
    });

    expect(registration.status).toBe(200);
    await expect(registration.json()).resolves.toEqual({ delivery: 'logged' });
    expect(registration.headers.get('set-cookie') ?? '').not.toContain('authjs.session-token');

    const signIn = await fetch(`${started.url}/v1/auth/sessions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: started.url,
      },
      body: JSON.stringify({
        email,
        password: 'password123',
        callbackUrl: '/',
      }),
    });

    expect(signIn.status).toBe(401);
    await expect(signIn.json()).resolves.toMatchObject({
      error: { code: 'EMAIL_NOT_VERIFIED' },
    });
  });

  function getStartedServer(): StartedServer {
    if (!server) {
      throw new Error('startServer did not complete');
    }
    return server;
  }
});

describe('services/node-server proxy policy', () => {
  it('strips forged forwarded origins from an API-only server by default', async () => {
    await withIsolatedServer({ serveWorkbench: false }, async (server) => {
      const csrf = await loadCsrfToken(server.url);
      const response = await fetch(`${server.url}${authBackendPath('signout')}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-auth-return-redirect': '1',
          'x-forwarded-host': 'attacker.example',
          'x-forwarded-proto': 'https',
          cookie: csrf.cookie,
        },
        body: new URLSearchParams({
          callbackUrl: '/login',
          csrfToken: csrf.token,
          json: 'true',
        }),
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as { url: string };
      expect(body.url).toBe(`${server.url}/login`);
      expect(body.url).not.toContain('attacker.example');
    });
  });

  it.each([
    { entry: 'option', trustProxyHeaders: true },
    { entry: 'environment', trustProxyHeadersEnv: '1' },
  ])(
    'accepts forwarded origins when trusted proxy headers are enabled by $entry',
    async ({ trustProxyHeaders, trustProxyHeadersEnv }) => {
      await withIsolatedServer(
        {
          serveWorkbench: false,
          trustProxyHeaders,
          trustProxyHeadersEnv,
          authOrigin: 'https://proxy.example',
        },
        async (server) => {
          const proxyHeaders = {
            'x-forwarded-host': 'proxy.example',
            'x-forwarded-proto': 'https',
            'x-forwarded-port': '443',
          };
          const csrf = await loadCsrfToken(server.url, proxyHeaders);
          const response = await fetch(`${server.url}${authBackendPath('signout')}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/x-www-form-urlencoded',
              'x-auth-return-redirect': '1',
              ...proxyHeaders,
              cookie: csrf.cookie,
            },
            body: new URLSearchParams({
              callbackUrl: '/login',
              csrfToken: csrf.token,
              json: 'true',
            }),
          });

          expect(response.status).toBe(200);
          await expect(response.json()).resolves.toEqual({
            url: 'https://proxy.example/login',
          });
        },
      );
    },
  );
});

interface IsolatedServerOptions {
  serveWorkbench: boolean;
  trustProxyHeaders?: boolean;
  trustProxyHeadersEnv?: string;
  authOrigin?: string;
}

async function withIsolatedServer(
  options: IsolatedServerOptions,
  run: (server: StartedServer) => Promise<void>,
): Promise<void> {
  const env = snapshotEnv(SERVER_ENV_KEYS);
  const workdir = mkdtempSync(join(tmpdir(), 'provon-node-server-proxy-'));
  let server: StartedServer | undefined;

  try {
    process.env.PROVON_DATA_RETENTION_INTERVAL_MS = '0';
    process.env.PROVON_AUTH_SECRET = 'node-server-proxy-test-secret';
    if (options.authOrigin) process.env.PROVON_AUTH_ORIGIN = options.authOrigin;
    else delete process.env.PROVON_AUTH_ORIGIN;
    delete process.env.PROVON_AUTH_TRUST_HOST;
    delete process.env.AUTH_TRUST_HOST;
    if (options.trustProxyHeadersEnv) {
      process.env.PROVON_TRUST_PROXY_HEADERS = options.trustProxyHeadersEnv;
    } else {
      delete process.env.PROVON_TRUST_PROXY_HEADERS;
    }

    const host = '127.0.0.1';
    server = await startServer({
      host,
      port: await findAvailablePort(host),
      dbUrl: `libsql:${join(workdir, 'meta.db')}`,
      meteringDbUrl: `libsql:${join(workdir, 'metering.db')}`,
      telemetryDbUrl: `duckdb:${join(workdir, 'telemetry.duckdb')}`,
      version: 'test',
      serveWorkbench: options.serveWorkbench,
      ...(options.trustProxyHeaders === undefined
        ? {}
        : { trustProxyHeaders: options.trustProxyHeaders }),
    });
    await run(server);
  } finally {
    await server?.close();
    restoreEnv(env);
    rmSync(workdir, { recursive: true, force: true });
  }
}

function snapshotEnv(keys: readonly ServerEnvKey[]): EnvSnapshot {
  return new Map(keys.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot: EnvSnapshot): void {
  for (const [key, value] of snapshot) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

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
  if (!isAddressInfo(address)) {
    throw new Error('Expected the port probe to allocate a TCP port');
  }

  await new Promise<void>((resolve, reject) => {
    probe.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });

  return address.port;
}

function isAddressInfo(address: string | AddressInfo | null): address is AddressInfo {
  return typeof address === 'object' && address !== null;
}

async function loadCsrfToken(
  baseUrl: string,
  headers?: HeadersInit,
): Promise<{ token: string; cookie: string }> {
  const response = await fetch(`${baseUrl}${authBackendPath('csrf')}`, { headers });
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
