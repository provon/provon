#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { pnpmInvocation } from '../../tooling/pnpm.js';
import { repositoryRoot } from '../../tooling/repository.js';

const OTEL_BASE_URL = requireEnv('PROVON_SMOKE_OTEL_BASE_URL');
const API_BASE_URL = requireEnv('PROVON_SMOKE_API_BASE_URL');
const customProjectId = process.env.PROVON_SMOKE_PROJECT_ID;
const customOrgId = process.env.PROVON_SMOKE_ORG_ID;
if (Boolean(customProjectId) !== Boolean(customOrgId)) {
  throw new Error('PROVON_SMOKE_PROJECT_ID and PROVON_SMOKE_ORG_ID must be set together');
}
const PROJECT_ID = customProjectId ?? 'project_provon_release_smoke';
const ORG_ID = customOrgId ?? 'org_provon_release_smoke';
const managesSmokeTenant = !customProjectId;
const WRANGLER = process.env.WRANGLER_BIN ?? './node_modules/.bin/wrangler';
const WRANGLER_CONFIG =
  process.env.PROVON_SMOKE_WRANGLER_CONFIG ?? 'services/cloudflare/wrangler.api.toml';
const WAIT_TIMEOUT_MS = positiveIntegerEnv('PROVON_SMOKE_WAIT_TIMEOUT_MS', 120_000);

const keyId = `apikey_smoke_${Date.now().toString(36)}_${randomBase64Url(6)}`;
const secretKey = `sk_provon_${randomBase62(32)}`;
const traceId = randomBytes(16).toString('hex');
const spanId = randomBytes(8).toString('hex');
const startedAt = performance.now();

let inserted = false;

try {
  if (managesSmokeTenant) ensureSmokeTenant();
  createTemporaryApiKey();
  inserted = true;

  if (process.argv.includes('--bench')) {
    runBenchmark();
    process.exitCode = 0;
  } else {
    const ingest = await postTrace();
    const read = await waitForTrace();

    console.log(
      JSON.stringify(
        {
          ok: true,
          traceId,
          ingestStatus: ingest.status,
          spanCount: read.length,
          durationMs: Math.round(performance.now() - startedAt),
        },
        null,
        2,
      ),
    );
  }
} finally {
  if (inserted) revokeTemporaryApiKey();
}

function createTemporaryApiKey(): void {
  const now = Date.now();
  const hashedSecretKey = sha256Base64Url(secretKey);
  const displaySecretKey = `${secretKey.slice(0, 14)}...${secretKey.slice(-4)}`;
  const capabilities = JSON.stringify(['telemetry:ingest', 'telemetry:read']);
  d1Execute(`INSERT INTO api_keys (
    id, org_id, project_id, capabilities,
    hashed_secret_key, display_secret_key, note, created_by_user_id,
    created_at, last_used_at, revoked_at
  ) VALUES (
    ${sqlString(keyId)}, ${sqlString(ORG_ID)}, ${sqlString(PROJECT_ID)},
    ${sqlString(capabilities)},
    ${sqlString(hashedSecretKey)}, ${sqlString(displaySecretKey)},
    'temporary telemetry warehouse smoke test key', NULL,
    ${now}, NULL, NULL
  );`);
}

function ensureSmokeTenant(): void {
  const now = Date.now();
  d1Execute(`
    INSERT INTO organizations (
      id, slug, name, kind, created_at, updated_at, deleted_at
    ) VALUES (
      ${sqlString(ORG_ID)}, 'provon-release-smoke', 'Provon release smoke',
      'standard', ${now}, ${now}, NULL
    )
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      deleted_at = NULL,
      updated_at = excluded.updated_at;

    INSERT INTO projects (
      id, org_id, slug, name, description, raw_payload_retention_days,
      archive_enabled, activated_at, created_at, updated_at, deleted_at
    ) VALUES (
      ${sqlString(PROJECT_ID)}, ${sqlString(ORG_ID)}, 'release-smoke',
      'Release smoke', 'Production release smoke telemetry.', 30,
      1, ${now}, ${now}, ${now}, NULL
    )
    ON CONFLICT(id) DO UPDATE SET
      org_id = excluded.org_id,
      deleted_at = NULL,
      updated_at = excluded.updated_at;
  `);
}

function revokeTemporaryApiKey(): void {
  d1Execute(`UPDATE api_keys SET revoked_at = ${Date.now()} WHERE id = ${sqlString(keyId)};`);
}

function runBenchmark() {
  const benchArgsAt = process.argv.indexOf('--bench');
  const benchArgs = benchArgsAt >= 0 ? process.argv.slice(benchArgsAt + 1) : [];
  const pnpm = pnpmInvocation(repositoryRoot);
  const result = spawnSync(
    pnpm.command,
    [...pnpm.argsPrefix, 'exec', 'tsx', 'scripts/benchmarks/otlp.ts', ...benchArgs],
    {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        PROVON_BENCH_API_KEY: secretKey,
        PROVON_BENCH_BASE_URL: OTEL_BASE_URL,
        PROVON_BENCH_PROJECT_ID: PROJECT_ID,
      },
      stdio: 'inherit',
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`bench-otlp exited with status ${result.status ?? 'unknown'}`);
  }
}

async function postTrace(): Promise<{ status: number; body: string }> {
  const nowNs = BigInt(Date.now()) * 1_000_000n;
  const body = JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'provon-smoke' } }],
        },
        scopeSpans: [
          {
            scope: { name: 'provon-smoke' },
            spans: [
              {
                traceId,
                spanId,
                name: 'telemetry.warehouse.smoke',
                kind: 1,
                startTimeUnixNano: String(nowNs),
                endTimeUnixNano: String(nowNs + 5_000_000n),
                attributes: [
                  { key: 'provon.smoke.kind', value: { stringValue: 'telemetry-warehouse' } },
                  { key: 'provon.smoke.trace_id', value: { stringValue: traceId } },
                ],
              },
            ],
          },
        ],
      },
    ],
  });

  const response = await fetch(`${OTEL_BASE_URL}/v1/traces`, {
    signal: AbortSignal.timeout(15_000),
    method: 'POST',
    headers: {
      authorization: `Bearer ${secretKey}`,
      'content-type': 'application/json',
    },
    body,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`OTLP write failed with HTTP ${response.status}: ${text}`);
  }
  return { status: response.status, body: text };
}

async function waitForTrace(): Promise<unknown[]> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  let lastError = '';
  while (Date.now() < deadline) {
    const response = await fetch(
      `${API_BASE_URL}/v1/projects/${encodeURIComponent(PROJECT_ID)}/traces/${traceId}/spans`,
      {
        signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${secretKey}` },
      },
    );
    const text = await response.text();
    if (response.ok) {
      const body = JSON.parse(text) as unknown;
      const spans = Array.isArray(body)
        ? body
        : isRecord(body) && Array.isArray(body.spans)
          ? body.spans
          : [];
      if (Array.isArray(spans) && spans.length > 0) return spans;
      lastError = `empty trace response: ${text}`;
    } else {
      lastError = `HTTP ${response.status}: ${text}`;
    }
    await sleep(3_000);
  }
  throw new Error(`Trace ${traceId} was not readable after polling: ${lastError}`);
}

function d1Execute(command: string): void {
  execFileSync(
    WRANGLER,
    [
      'd1',
      'execute',
      'PROVON_META_DB',
      '--remote',
      '--config',
      WRANGLER_CONFIG,
      '--command',
      command,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

function randomBase64Url(byteLength: number): string {
  return randomBytes(byteLength).toString('base64url');
}

function randomBase62(length: number): string {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const maxUnbiasedByte = Math.floor(256 / alphabet.length) * alphabet.length;
  let value = '';
  while (value.length < length) {
    for (const byte of randomBytes(Math.max((length - value.length) * 2, 16))) {
      if (byte >= maxUnbiasedByte) continue;
      value += alphabet[byte % alphabet.length];
      if (value.length === length) break;
    }
  }
  return value;
}

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

function sqlString(value: unknown): string {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be set`);
  }
  return value;
}

function positiveIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
