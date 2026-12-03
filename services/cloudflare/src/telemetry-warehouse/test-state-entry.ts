/**
 * Synthetic test-only warehouse entry declared in `wrangler.integration-telemetry.toml`.
 * Colocated beside the telemetry-warehouse production module it emulates; it records
 * append/retention/query traffic and the injected fault status in its R2 binding for
 * the integration runner. It is never deployed as a production Worker.
 */
interface IntegrationTelemetryWorkerEnv {
  PROVON_TEST_TELEMETRY_STATE: R2Bucket;
}

const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const MAX_STATE_RECORDS = 100;

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/health') {
      return Response.json({ ok: true });
    }
    if (request.method === 'GET' && url.pathname === '/__test/state') {
      return readRecordedState(env.PROVON_TEST_TELEMETRY_STATE);
    }
    if (request.method === 'POST' && url.pathname === '/__test/faults') {
      return configureFaults(request, env.PROVON_TEST_TELEMETRY_STATE);
    }
    if (request.method === 'DELETE' && url.pathname === '/__test/faults') {
      await env.PROVON_TEST_TELEMETRY_STATE.delete('control/faults.json');
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST' && url.pathname === '/append') {
      return recordAppend(request, env.PROVON_TEST_TELEMETRY_STATE);
    }
    if (request.method === 'POST' && url.pathname === '/retention/delete') {
      return recordRetention(request, env.PROVON_TEST_TELEMETRY_STATE);
    }
    if (
      request.method === 'POST' &&
      /^\/api\/v1\/accounts\/[^/]+\/basin-sql\/query\/[^/]+$/.test(url.pathname)
    ) {
      return recordQuery(request, env.PROVON_TEST_TELEMETRY_STATE);
    }
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<IntegrationTelemetryWorkerEnv>;

async function recordAppend(request: Request, bucket: R2Bucket): Promise<Response> {
  const payload = await readJsonObject(request);
  if (payload instanceof Response) return payload;
  const organizationId = request.headers.get('x-provon-telemetry-warehouse-organization-id');
  if (!organizationId) {
    return Response.json({ error: 'Missing organization id' }, { status: 400 });
  }
  const rows = objectValue(payload.rows);
  const rowsAppended = rows
    ? Object.values(rows).reduce<number>(
        (count, value) => count + (Array.isArray(value) ? value.length : 0),
        0,
      )
    : 0;
  await record(bucket, 'appends', {
    organizationId,
    rowsAppended,
    payload,
  });
  const faultStatus = await configuredFaultStatus(bucket, 'appendStatus');
  if (faultStatus) {
    return Response.json({ error: 'Injected append failure' }, { status: faultStatus });
  }
  return Response.json({ rowsAppended });
}

async function recordRetention(request: Request, bucket: R2Bucket): Promise<Response> {
  const payload = await readJsonObject(request);
  if (payload instanceof Response) return payload;
  await record(bucket, 'retention', { payload });
  return Response.json({ rowsAffected: 0 });
}

async function recordQuery(request: Request, bucket: R2Bucket): Promise<Response> {
  const payload = await readJsonObject(request);
  if (payload instanceof Response) return payload;
  if (typeof payload.query !== 'string' || payload.query.trim().length === 0) {
    return Response.json({ error: 'Missing query' }, { status: 400 });
  }
  await record(bucket, 'queries', { query: payload.query });
  const faultStatus = await configuredFaultStatus(bucket, 'queryStatus');
  if (faultStatus) {
    return Response.json({ error: 'Injected query failure' }, { status: faultStatus });
  }
  return Response.json({ success: true, result: { rows: [], schema: [], metrics: {} } });
}

async function configureFaults(request: Request, bucket: R2Bucket): Promise<Response> {
  const payload = await readJsonObject(request);
  if (payload instanceof Response) return payload;
  const faults: Record<string, number> = {};
  for (const name of ['appendStatus', 'queryStatus'] as const) {
    const value = payload[name];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || Number(value) < 400 || Number(value) > 599) {
      return Response.json({ error: `${name} must be an HTTP error status` }, { status: 400 });
    }
    faults[name] = Number(value);
  }
  await bucket.put('control/faults.json', JSON.stringify(faults));
  return Response.json(faults);
}

async function configuredFaultStatus(
  bucket: R2Bucket,
  name: 'appendStatus' | 'queryStatus',
): Promise<number | undefined> {
  const object = await bucket.get('control/faults.json');
  if (!object) return undefined;
  const faults = objectValue(await object.json());
  const value = faults?.[name];
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

async function record(
  bucket: R2Bucket,
  kind: 'appends' | 'queries' | 'retention',
  value: Record<string, unknown>,
): Promise<void> {
  const key = `${kind}/${Date.now()}-${crypto.randomUUID()}.json`;
  await bucket.put(key, JSON.stringify({ kind, ...value }));
}

async function readRecordedState(bucket: R2Bucket): Promise<Response> {
  const records: unknown[] = [];
  for (const prefix of ['appends/', 'queries/', 'retention/']) {
    const page = await bucket.list({ prefix, limit: MAX_STATE_RECORDS });
    for (const object of page.objects) {
      if (records.length >= MAX_STATE_RECORDS) break;
      const stored = await bucket.get(object.key);
      if (!stored) continue;
      records.push(await stored.json());
    }
  }
  return Response.json({
    appends: records.filter((record) => recordKind(record) === 'appends'),
    queries: records.filter((record) => recordKind(record) === 'queries'),
    retention: records.filter((record) => recordKind(record) === 'retention'),
  });
}

function recordKind(value: unknown): unknown {
  return objectValue(value)?.kind;
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | Response> {
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    return Response.json({ error: 'Request body too large' }, { status: 413 });
  }
  const body = await readBodyBytes(request.body, MAX_REQUEST_BYTES);
  if (body instanceof Response) return body;
  try {
    const value = JSON.parse(new TextDecoder().decode(body));
    const object = objectValue(value);
    return object ?? Response.json({ error: 'Expected JSON object' }, { status: 400 });
  } catch {
    return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  }
}

async function readBodyBytes(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array | Response> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel('request body limit exceeded');
        return Response.json({ error: 'Request body too large' }, { status: 413 });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}
