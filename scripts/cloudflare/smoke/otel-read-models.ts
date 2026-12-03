#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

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
const WAIT_TIMEOUT_MS = positiveIntegerEnv('PROVON_SMOKE_WAIT_TIMEOUT_MS', 180_000);
const REQUEST_TIMEOUT_MS = positiveIntegerEnv('PROVON_SMOKE_REQUEST_TIMEOUT_MS', 60_000);

const suffix = `${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
const keyId = `apikey_smoke_readmodels_${suffix}`;
const secretKey = `sk_provon_${randomBase62(32)}`;
const traceId = randomBytes(16).toString('hex');
const rootSpanId = randomBytes(8).toString('hex');
const childSpanId = randomBytes(8).toString('hex');
const userId = `user_smoke_${suffix}`;
const conversationId = `conv_smoke_${suffix}`;
const model = process.env.PROVON_SMOKE_MODEL ?? 'gpt-4o-mini';
const startedAt = performance.now();

interface ApiRow {
  [key: string]: unknown;
  event_name?: string;
  metric_name?: string;
  traceId?: string;
  trace_id?: string;
  conversationId?: string;
  conversation_id?: string;
  userId?: string;
  user_id?: string;
  userIds?: unknown;
  user_ids?: unknown;
  models?: unknown;
}

interface ApiResponse {
  [key: string]: unknown;
  spans?: ApiRow[];
  logs?: ApiRow[];
  metrics?: ApiRow[];
  traces?: ApiRow[];
  conversations?: ApiRow[];
  users?: ApiRow[];
  spanSummaries?: ApiRow[];
  summary?: ApiRow;
}

interface OtlpResponse {
  status: number;
  body: string;
}

let inserted = false;

try {
  if (managesSmokeTenant) ensureSmokeTenant();
  createTemporaryApiKey();
  inserted = true;

  const ingest = await postTrace();
  console.log(JSON.stringify({ stage: 'ingest', status: ingest.status, traceId }));
  for (const signal of ['logs', 'metrics']) {
    const response = await fetch(`${OTEL_BASE_URL}/v1/${signal}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      method: 'POST',
      headers: { authorization: `Bearer ${secretKey}`, 'content-type': 'application/json' },
      body: '{}',
    });
    const body = await response.json();
    if (response.status !== 501 || body.error?.code !== 'OTLP_SIGNAL_NOT_ENABLED') {
      throw new Error(`Reserved OTLP ${signal} must return OTLP_SIGNAL_NOT_ENABLED`);
    }
  }
  const directSpans = await waitFor('trace spans', async () => {
    const response = await getJson(`/v1/traces/${encodeURIComponent(traceId)}/spans?limit=20`);
    const spans = Array.isArray(response) ? response : response.spans;
    if (!Array.isArray(spans) || spans.length < 2) {
      throw new Error(`expected at least 2 spans, got ${JSON.stringify(response)}`);
    }
    return { count: spans.length };
  });
  const trace = await waitFor('trace overview', async () => {
    const overview = await getJson(`/v1/traces/${encodeURIComponent(traceId)}?limit=20`);
    const spanSummaries = Array.isArray(overview.spanSummaries) ? overview.spanSummaries : [];
    if (spanSummaries.length < 2) {
      throw new Error(
        `expected at least 2 spanSummaries, got ${spanSummaries.length}: ${JSON.stringify(overview)}`,
      );
    }
    if (overview.summary?.userId !== userId) {
      throw new Error(`trace summary userId ${JSON.stringify(overview.summary?.userId)}`);
    }
    if (overview.summary?.conversationId !== conversationId) {
      throw new Error(
        `trace summary conversationId ${JSON.stringify(overview.summary?.conversationId)}`,
      );
    }
    if (overview.summary?.modelId !== model) {
      throw new Error(`trace summary modelId ${JSON.stringify(overview.summary?.modelId)}`);
    }
    return { spanSummaryCount: spanSummaries.length };
  });

  const traceList = await waitFor('trace list', async () => {
    const response = await getJson(
      `/v1/traces?limit=20&query=${encodeURIComponent(traceId)}&searchType=trace-id`,
    );
    const rows = Array.isArray(response.traces) ? response.traces : [];
    const row = rows.find((item) => item.traceId === traceId || item.trace_id === traceId);
    if (!row) throw new Error(`trace ${traceId} not found in list`);
    return { count: rows.length };
  });

  const conversations = await waitFor('conversation summary', async () => {
    const response = await getJson(
      `/v1/conversations?limit=20&search=${encodeURIComponent(
        conversationId,
      )}&userId=${encodeURIComponent(userId)}`,
    );
    const rows = Array.isArray(response.conversations) ? response.conversations : [];
    const row = rows.find(
      (item) => item.conversationId === conversationId || item.conversation_id === conversationId,
    );
    if (!row) throw new Error(`conversation ${conversationId} not found`);
    const userIds = row.userIds ?? row.user_ids ?? [];
    const models = row.models ?? [];
    if (!Array.isArray(userIds) || !userIds.includes(userId)) {
      throw new Error(`conversation userIds ${JSON.stringify(userIds)}`);
    }
    if (!Array.isArray(models) || !models.includes(model)) {
      throw new Error(`conversation models ${JSON.stringify(models)}`);
    }
    return { count: rows.length };
  });

  const users = await waitFor('user summary', async () => {
    const response = await getJson(
      `/v1/observed-users?limit=20&search=${encodeURIComponent(userId)}`,
    );
    const rows = Array.isArray(response.users) ? response.users : [];
    const row = rows.find((item) => item.userId === userId || item.user_id === userId);
    if (!row) throw new Error(`user ${userId} not found`);
    const models = row.models ?? [];
    if (!Array.isArray(models) || !models.includes(model)) {
      throw new Error(`user models ${JSON.stringify(models)}`);
    }
    return { count: rows.length };
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        traceId,
        conversationId,
        userId,
        ingestStatus: ingest.status,
        reservedSignalsRejected: ['logs', 'metrics'],
        directSpanCount: directSpans.count,
        traceSpanSummaries: trace.spanSummaryCount,
        traceListRows: traceList.count,
        conversationRows: conversations.count,
        userRows: users.count,
        durationMs: Math.round(performance.now() - startedAt),
      },
      null,
      2,
    ),
  );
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
    'temporary online read model smoke test key', NULL,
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

async function postTrace(): Promise<OtlpResponse> {
  const nowNs = BigInt(Date.now()) * 1_000_000n;
  const commonAttributes = [
    attr('user.id', userId),
    attr('user.hash', `hash_${suffix}`),
    attr('session.id', `session_${suffix}`),
    attr('gen_ai.operation.name', 'chat'),
    attr('gen_ai.provider.name', 'openai'),
    attr('gen_ai.conversation.id', conversationId),
    attr('gen_ai.request.model', model),
    attr('gen_ai.response.model', model),
    attr('gen_ai.agent.id', `agent_${suffix}`),
    attr('gen_ai.agent.name', 'Online Time Bucket Smoke Agent'),
    attr('gen_ai.workflow.name', 'online_time_bucket_smoke'),
    intAttr('gen_ai.usage.input_tokens', 17),
    intAttr('gen_ai.usage.output_tokens', 11),
  ];
  const body = JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: [
            attr('service.name', 'provon-online-smoke'),
            attr('service.version', '0.1.0'),
            attr('deployment.environment.name', 'production-smoke'),
          ],
        },
        scopeSpans: [
          {
            scope: { name: 'provon-online-smoke' },
            spans: [
              {
                traceId,
                spanId: rootSpanId,
                name: 'online.time_bucket.root',
                kind: 1,
                startTimeUnixNano: String(nowNs),
                endTimeUnixNano: String(nowNs + 20_000_000n),
                status: { code: 1 },
                attributes: commonAttributes,
              },
              {
                traceId,
                spanId: childSpanId,
                parentSpanId: rootSpanId,
                name: 'online.time_bucket.child.tool',
                kind: 1,
                startTimeUnixNano: String(nowNs + 2_000_000n),
                endTimeUnixNano: String(nowNs + 10_000_000n),
                status: { code: 1 },
                attributes: [
                  ...commonAttributes,
                  attr('gen_ai.tool.name', 'lookup_smoke_context'),
                  attr('gen_ai.tool.type', 'function'),
                ],
              },
            ],
          },
        ],
      },
    ],
  });

  return postOtlp('traces', body);
}

async function postOtlp(
  signal: 'traces' | 'logs' | 'metrics',
  body: string,
): Promise<OtlpResponse> {
  const response = await fetch(`${OTEL_BASE_URL}/v1/${signal}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    method: 'POST',
    headers: {
      authorization: `Bearer ${secretKey}`,
      'content-type': 'application/json',
    },
    body,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`OTLP ${signal} write failed with HTTP ${response.status}: ${text}`);
  }
  return { status: response.status, body: text };
}

async function getJson(path: string): Promise<ApiResponse> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { authorization: `Bearer ${secretKey}` },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`GET ${path} failed with HTTP ${response.status}: ${text}`);
  }
  return JSON.parse(text) as ApiResponse;
}

async function waitFor<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      return await fn();
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(3_000);
  }
  throw new Error(`${label} was not ready after polling: ${lastError}`);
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

function attr(key: string, value: string): { key: string; value: { stringValue: string } } {
  return { key, value: { stringValue: value } };
}

function intAttr(key: string, value: number): { key: string; value: { intValue: string } } {
  return { key, value: { intValue: String(value) } };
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
