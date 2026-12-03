import type { BasinSqlTelemetryConfig } from '../../config/worker-config.js';
import type {
  CompiledSqlQuery,
  TelemetryQueryExecutionOptions,
  TelemetryQueryExecutor,
} from '@provon/telemetry-store/sql/query-executor';

const DEFAULT_BASIN_SQL_API_BASE_URL = 'https://api.sql.cloudflarestorage.com';
const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 4 * 1024;
const defaultFetch: typeof fetch = (input, init) => fetch(input, init);

interface BasinSqlApiError {
  readonly code?: unknown;
  readonly message?: unknown;
}

class WorkerBasinSqlQueryError extends Error {
  constructor(
    readonly status: number,
    readonly bodyText: string,
    readonly truncated: boolean,
    readonly errors: BasinSqlApiError[] = [],
  ) {
    super(
      `Cloudflare Basin SQL query failed: ${status} ${bodyText}${truncated ? '... [truncated]' : ''}`,
    );
    this.name = 'WorkerBasinSqlQueryError';
  }
}

interface WorkerBasinSqlExecutorOptions {
  readonly config: BasinSqlTelemetryConfig;
  readonly fetchImpl?: typeof fetch;
}

export function createWorkerBasinSqlExecutor(
  config: BasinSqlTelemetryConfig,
  fetchImpl: typeof fetch = defaultFetch,
): TelemetryQueryExecutor {
  return new WorkerBasinSqlExecutor({ config, fetchImpl });
}

class WorkerBasinSqlExecutor implements TelemetryQueryExecutor {
  private readonly config: BasinSqlTelemetryConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: WorkerBasinSqlExecutorOptions) {
    this.config = opts.config;
    this.fetchImpl = opts.fetchImpl ?? defaultFetch;
  }

  async execute<T = Record<string, unknown>>(
    query: CompiledSqlQuery,
    options?: TelemetryQueryExecutionOptions,
  ): Promise<{ rows: T[] }> {
    const sql = normalizeBasinSql(inlineBasinSqlParams(query));
    if (isMutatingSql(sql)) {
      throw new Error('Cloudflare Basin SQL telemetry backend is read-only');
    }
    const startedAtMs = nowMs();
    const fingerprint = stableContentFingerprint(sql);
    const sqlBytes = byteLength(sql);
    let loggedFailure = false;
    try {
      const response = await this.fetchImpl(this.queryUrl(), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.apiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ warehouse: this.warehouseName(), query: sql }),
        signal: options?.signal,
      });
      if (!response.ok) {
        const errorBody = await readResponseTextWithLimit(response, MAX_ERROR_BODY_BYTES);
        logBasinSqlQuery('failed', {
          fingerprint,
          durationMs: elapsedMs(startedAtMs),
          sqlBytes,
          status: response.status,
          responseBytes: byteLength(errorBody.text),
          truncated: errorBody.truncated,
        });
        loggedFailure = true;
        throw new WorkerBasinSqlQueryError(response.status, errorBody.text, errorBody.truncated);
      }
      const bodyText = await readResponseTextWithLimit(response, DEFAULT_MAX_RESPONSE_BYTES);
      if (bodyText.truncated) {
        logBasinSqlQuery('truncated', {
          fingerprint,
          durationMs: elapsedMs(startedAtMs),
          sqlBytes,
          status: response.status,
          responseBytes: byteLength(bodyText.text),
          truncated: true,
        });
        loggedFailure = true;
        throw new Error(
          `Cloudflare Basin SQL response exceeded ${DEFAULT_MAX_RESPONSE_BYTES} bytes; add a LIMIT or narrower projection`,
        );
      }
      const rows = parseBasinSqlResultRows<T>(bodyText.text);
      logBasinSqlQuery('completed', {
        fingerprint,
        durationMs: elapsedMs(startedAtMs),
        sqlBytes,
        status: response.status,
        rowCount: rows.length,
        responseBytes: byteLength(bodyText.text),
        truncated: false,
      });
      return { rows };
    } catch (err) {
      if (!loggedFailure) {
        logBasinSqlQuery('errored', {
          fingerprint,
          durationMs: elapsedMs(startedAtMs),
          sqlBytes,
          error: errorMessage(err),
        });
      }
      throw err;
    }
  }

  /**
   * Overriding apiBaseUrl never bypasses the Basin SQL path; the canonical
   * /api/v1/accounts/{accountId}/basin-sql/query/{bucketName} suffix is always appended.
   */
  private queryUrl(): string {
    const baseUrl = this.config.apiBaseUrl ?? DEFAULT_BASIN_SQL_API_BASE_URL;
    const accountId = encodeURIComponent(this.config.accountId);
    const bucketName = encodeURIComponent(this.config.bucketName);
    return `${baseUrl.replace(/\/$/, '')}/api/v1/accounts/${accountId}/basin-sql/query/${bucketName}`;
  }

  /** Basin warehouse identity is `{accountId}_{bucketName}` (first `_` split), per wrangler. */
  private warehouseName(): string {
    return `${this.config.accountId}_${this.config.bucketName}`;
  }
}

/**
 * Classifies missing-table cases from both non-2xx HTTP errors and the 200
 * `{success:false, errors:[...]}` business envelope. Auth failures (401/403)
 * are never missing-table.
 */
export function isBasinSqlMissingTableError(error: unknown, tableName: string): boolean {
  if (!(error instanceof WorkerBasinSqlQueryError)) return false;
  if (error.status === 401 || error.status === 403) return false;
  const normalizedTable = tableName.toLowerCase();
  const candidates = [error.bodyText, ...error.errors.map((entry) => String(entry.message ?? ''))]
    .join('\n')
    .toLowerCase();
  if (!candidates.includes(normalizedTable)) return false;
  return (
    candidates.includes('iceberg table not found') ||
    candidates.includes('table not found') ||
    candidates.includes('does not exist')
  );
}

function normalizeBasinSql(sql: string): string {
  return sql.replace(/\s+OFFSET\s+0\b/gi, '');
}

export function cloudflareBasinSqlConnectionFingerprint(config: BasinSqlTelemetryConfig): string {
  return [
    'cloudflare-basin-sql',
    config.accountId,
    config.bucketName,
    config.namespace,
    config.spansTable,
    config.logsTable,
    config.metricsTable,
    config.apiBaseUrl ?? DEFAULT_BASIN_SQL_API_BASE_URL,
    stableContentFingerprint(config.apiToken),
  ].join('|');
}

export function inlineBasinSqlParams(query: CompiledSqlQuery): string {
  return query.sql.replace(/\$(\d+)\b/g, (placeholder, rawIndex: string) => {
    const index = Number(rawIndex);
    if (!Number.isInteger(index) || index < 1 || index > query.params.length) {
      throw new Error(`Missing Basin SQL parameter for placeholder ${placeholder}`);
    }
    return basinSqlLiteral(query.params[index - 1]);
  });
}

function basinSqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Basin SQL parameter must be a finite number');
    return String(value);
  }
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (value instanceof Date) return `'${escapeSqlString(value.toISOString())}'`;
  if (typeof value === 'string') return `'${escapeSqlString(value)}'`;
  throw new Error(`Unsupported Basin SQL parameter type: ${typeof value}`);
}

function escapeSqlString(value: string): string {
  return value.replaceAll("'", "''");
}

function isMutatingSql(sql: string): boolean {
  return /^\s*(insert|update|delete|create|drop|alter|merge|copy|truncate)\b/i.test(sql);
}

/**
 * Strict Basin SQL response shape (wrangler reference client 4.154.0):
 * success: { success: true, result: { schema, rows, metrics } }
 * failure: { success: false, errors: [{ code, message }] }
 * Any missing/non-array rows, missing success flag, or error list raises — no silent
 * fallback to empty results.
 */
function parseBasinSqlResultRows<T>(bodyText: string): T[] {
  const body = parseJsonObject(bodyText);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Cloudflare Basin SQL response was not a JSON object');
  }
  const record = body as Record<string, unknown>;
  if (record.success === false || (Array.isArray(record.errors) && record.errors.length > 0)) {
    const rawErrors = Array.isArray(record.errors) ? record.errors : [];
    const errors = rawErrors.map((entry) =>
      entry && typeof entry === 'object' ? (entry as BasinSqlApiError) : { message: String(entry) },
    );
    const detail = errors
      .map((entry) =>
        entry.message
          ? `${entry.code ?? 'error'}: ${String(entry.message)}`
          : String(entry.code ?? 'error'),
      )
      .join('; ');
    throw new WorkerBasinSqlQueryError(200, detail || 'unknown error', false, errors);
  }
  if (record.success !== true) {
    throw new Error('Cloudflare Basin SQL response missing "success" flag');
  }
  if (!record.result || typeof record.result !== 'object' || Array.isArray(record.result)) {
    throw new Error('Cloudflare Basin SQL response missing "result" object');
  }
  const result = record.result as Record<string, unknown>;
  if (!Array.isArray(result.rows)) {
    throw new Error('Cloudflare Basin SQL response "result.rows" is not an array');
  }
  for (const row of result.rows) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(
        'Cloudflare Basin SQL response "result.rows" entries must be objects (not arrays or scalars)',
      );
    }
  }
  return result.rows as T[];
}

function parseJsonObject(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    throw new Error(`Cloudflare Basin SQL returned invalid JSON: ${errorMessage(err)}`);
  }
}

async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  const safeMaxBytes = Math.max(1, Math.floor(maxBytes));
  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const bytes = Number(contentLength);
    if (Number.isFinite(bytes) && bytes > safeMaxBytes) {
      return { text: '', truncated: true };
    }
  }

  if (!response.body) {
    const text = await response.text();
    return {
      text: byteLength(text) > safeMaxBytes ? truncateUtf8Text(text, safeMaxBytes) : text,
      truncated: byteLength(text) > safeMaxBytes,
    };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > safeMaxBytes) {
        const allowedBytes = Math.max(0, value.byteLength - (bytes - safeMaxBytes));
        if (allowedBytes > 0) {
          chunks.push(decoder.decode(value.slice(0, allowedBytes), { stream: true }));
        }
        truncated = true;
        await reader.cancel('response size limit exceeded');
        break;
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    reader.releaseLock();
  }
  if (!truncated) chunks.push(decoder.decode());
  return { text: chunks.join(''), truncated };
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function truncateUtf8Text(text: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(text);
  return new TextDecoder().decode(bytes.slice(0, maxBytes));
}

function nowMs(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

function elapsedMs(startedAtMs: number): number {
  return Math.max(0, Math.round(nowMs() - startedAtMs));
}

function logBasinSqlQuery(
  status: 'completed' | 'failed' | 'truncated' | 'errored',
  details: Record<string, unknown>,
): void {
  const payload = { backend: 'cloudflare-basin-sql', ...details };
  if (status === 'completed') {
    console.info('[basin-sql] query completed', payload);
    return;
  }
  if (status === 'failed' || status === 'truncated') {
    console.warn(`[basin-sql] query ${status}`, payload);
    return;
  }
  console.error('[basin-sql] query errored', payload);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function stableContentFingerprint(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
