import { WorkerEntrypoint } from 'cloudflare:workers';
import type { TelemetryWarehouseEnv } from '../env.js';
import { internalErrorResponse } from '../platform/error-response.js';
import { TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER } from '@provon/telemetry-store/warehouse';
import { telemetryOrgNamespace } from '@provon/telemetry-store/schema/org-tables';
import { TelemetryWarehouseExecutorContainer } from './container.js';
import { namespaceFromTableIdentifier, telemetryWarehouseShardName } from './sharding.js';

export { TelemetryWarehouseExecutorContainer };
export { TELEMETRY_WAREHOUSE_EXECUTOR_SHARD_COUNT } from './sharding.js';

const CONTAINER_ORIGIN = 'http://container';
const APPEND_PATH = '/append';
const RETENTION_DELETE_PATH = '/retention/delete';
const HEALTH_PATH = '/health';

export default class TelemetryWarehouseEntrypoint extends WorkerEntrypoint<TelemetryWarehouseEnv> {
  override async fetch(request: Request): Promise<Response> {
    try {
      return await handleTelemetryWarehouseRequest(request, this.env);
    } catch (err) {
      return internalErrorResponse(err);
    }
  }
}

export async function handleTelemetryWarehouseRequest(
  request: Request,
  env: TelemetryWarehouseEnv,
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  if (pathname !== APPEND_PATH && pathname !== RETENTION_DELETE_PATH && pathname !== HEALTH_PATH) {
    return new Response('Not found', { status: 404 });
  }
  const allowedMethod = pathname === HEALTH_PATH ? 'GET' : 'POST';
  if (request.method !== allowedMethod) {
    return new Response('Method not allowed', {
      status: 405,
      headers: { Allow: allowedMethod },
    });
  }

  const binding = env.PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_CONTAINER;
  if (!binding) {
    return Response.json(
      { error: 'Missing required binding: PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_CONTAINER' },
      { status: 500 },
    );
  }
  if (pathname === HEALTH_PATH) return Response.json({ ok: true });

  const namespace = await resolveTargetNamespace(request, pathname);
  if (namespace instanceof Response) return namespace;

  const container = binding.getByName(telemetryWarehouseShardName(namespace));
  return container.fetch(toContainerRequest(request, url, env, namespace));
}

/**
 * Determines which organization namespace a mutation belongs to.
 *
 * Appends carry the organization in a header; retention deletes name a
 * namespace-qualified Iceberg table instead, so the namespace is recovered from
 * the table identifier to keep both paths on the same shard.
 */
async function resolveTargetNamespace(
  request: Request,
  pathname: string,
): Promise<string | Response> {
  if (pathname === APPEND_PATH) {
    const organizationId = optionalString(
      request.headers.get(TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER),
    );
    if (!organizationId) {
      return Response.json(
        { error: `Missing required append header: ${TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER}` },
        { status: 400 },
      );
    }
    // Raw provider organization ids may contain `-` or other characters that are
    // not legal unquoted Iceberg identifiers. Normalize through the single
    // shared org-id -> namespace contract so writes land in the same legal
    // namespace the read side (`telemetryOrgTables`) resolves; there is no
    // private per-deployment alias and no dual-name mapping.
    try {
      return telemetryOrgNamespace(organizationId);
    } catch {
      return Response.json(
        { error: `Invalid organization namespace: ${organizationId}` },
        { status: 400 },
      );
    }
  }

  const payload = await readJsonObject(request);
  if (payload instanceof Response) return payload;
  const table = optionalString(payload.table);
  if (!table) {
    return Response.json(
      { error: 'Missing required telemetry warehouse mutation field: table' },
      { status: 400 },
    );
  }
  const namespace = namespaceFromTableIdentifier(table);
  if (!namespace) {
    return Response.json(
      { error: 'Telemetry warehouse mutation table must be a namespace-qualified Iceberg table' },
      { status: 400 },
    );
  }
  return namespace;
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | Response> {
  const payload = await request
    .clone()
    .json()
    .catch(() => null);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return Response.json({ error: 'Expected JSON object request body' }, { status: 400 });
  }
  return payload as Record<string, unknown>;
}

function toContainerRequest(
  request: Request,
  url: URL,
  env: TelemetryWarehouseEnv,
  namespace: string,
): Request {
  const headers = new Headers(request.headers);
  headers.set(TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER, namespace);
  const serviceToken = optionalString(env.PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN);
  if (serviceToken) headers.set('authorization', `Bearer ${serviceToken}`);
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body;
  return new Request(`${CONTAINER_ORIGIN}${url.pathname}${url.search}`, {
    body,
    ...(body ? ({ duplex: 'half' } as RequestInit) : {}),
    headers,
    method: request.method,
  });
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
