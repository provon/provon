import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TelemetryWarehouseEnv } from '../env.js';
import { TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER } from '@provon/telemetry-store/warehouse';
import {
  telemetryOrgNamespace,
  telemetryOrgTables,
} from '@provon/telemetry-store/schema/org-tables';

const containersMock = vi.hoisted(() => ({
  getContainer: vi.fn(),
}));

vi.mock('@cloudflare/containers', () => ({
  Container: class {},
}));

vi.mock('cloudflare:workers', () => ({
  WorkerEntrypoint: class {},
  env: {},
}));

describe('Telemetry warehouse container entry', () => {
  beforeEach(() => {
    containersMock.getContainer.mockReset();
  });

  it('routes append requests to the organization shard', async () => {
    const fetchImpl = vi.fn(async (_request: Request) => Response.json({ rowsAppended: 1 }));
    containersMock.getContainer.mockReturnValue({ fetch: fetchImpl });
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const response = await handleTelemetryWarehouseRequest(
      jsonRequest('/append', { organizationId: 'org_1', rows: { spans: [] } }, 'org_1'),
      env(),
    );

    expect(response.status).toBe(200);
    expect(containersMock.getContainer).toHaveBeenCalledWith('warehouse-v1-57');
    const forwarded = fetchImpl.mock.calls[0]?.[0] as Request;
    expect(forwarded.url).toBe('http://container/append');
    await expect(forwarded.json()).resolves.toEqual({
      organizationId: 'org_1',
      rows: { spans: [] },
    });
  });

  it('routes append requests from the organization header without parsing the body', async () => {
    const fetchImpl = vi.fn(async (_request: Request) => Response.json({ rowsAppended: 1 }));
    containersMock.getContainer.mockReturnValue({ fetch: fetchImpl });
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const response = await handleTelemetryWarehouseRequest(
      new Request('https://example.com/append', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER]: 'org_1',
        },
        body: '{',
      }),
      env(),
    );

    expect(response.status).toBe(200);
    expect(containersMock.getContainer).toHaveBeenCalledWith('warehouse-v1-57');
    const forwarded = fetchImpl.mock.calls[0]?.[0] as Request;
    expect(forwarded.url).toBe('http://container/append');
    await expect(forwarded.text()).resolves.toBe('{');
  });

  it('uses the same shard for append and retention mutations in one namespace', async () => {
    const fetchImpl = vi.fn(async (_request: Request) => Response.json({ ok: true }));
    containersMock.getContainer.mockReturnValue({ fetch: fetchImpl });
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    await handleTelemetryWarehouseRequest(
      jsonRequest('/append', { organizationId: 'org_abc', rows: {} }, 'org_abc'),
      env(),
    );
    await handleTelemetryWarehouseRequest(
      jsonRequest('/retention/delete', {
        table: 'org_abc.spans',
        cutoffDate: '2026-01-01',
        maxFiles: 100,
      }),
      env(),
    );

    expect(containersMock.getContainer.mock.calls).toEqual([
      ['warehouse-v1-54'],
      ['warehouse-v1-54'],
    ]);
  });

  it('rejects append requests missing the organization header', async () => {
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const response = await handleTelemetryWarehouseRequest(
      jsonRequest('/append', { organizationId: 'org_1', rows: { spans: [] } }),
      env(),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: `Missing required append header: ${TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER}`,
    });
    expect(containersMock.getContainer).not.toHaveBeenCalled();
  });

  it('normalizes dash-containing raw org ids through the shared namespace contract', async () => {
    const fetchImpl = vi.fn(async (_request: Request) => Response.json({ rowsAppended: 1 }));
    containersMock.getContainer.mockReturnValue({ fetch: fetchImpl });
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const raw = 'qa-ds-org-b1349155';
    const expectedNamespace = telemetryOrgNamespace(raw);
    const response = await handleTelemetryWarehouseRequest(
      jsonRequest('/append', { organizationId: raw, rows: { spans: [] } }, raw),
      env(),
    );

    expect(response.status).toBe(200);
    expect(containersMock.getContainer).toHaveBeenCalledTimes(1);
    const forwarded = fetchImpl.mock.calls[0]?.[0] as Request;
    // The write namespace must be byte-identical to the read-side resolved namespace.
    expect(forwarded.headers.get(TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER)).toBe(
      expectedNamespace,
    );
    expect(telemetryOrgTables(raw).namespace).toBe(expectedNamespace);
    await expect(forwarded.json()).resolves.toEqual({
      organizationId: raw,
      rows: { spans: [] },
    });
  });

  it('keeps already-legal raw org ids unchanged', async () => {
    const fetchImpl = vi.fn(async (_request: Request) => Response.json({ rowsAppended: 1 }));
    containersMock.getContainer.mockReturnValue({ fetch: fetchImpl });
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const raw = 'org01a17d717448790faae7f2296c83cc28';
    const response = await handleTelemetryWarehouseRequest(
      jsonRequest('/append', { organizationId: raw, rows: { spans: [] } }, raw),
      env(),
    );

    expect(response.status).toBe(200);
    const forwarded = fetchImpl.mock.calls[0]?.[0] as Request;
    expect(forwarded.headers.get(TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER)).toBe(raw);
  });

  it('rejects mutation methods that would otherwise start a container', async () => {
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const response = await handleTelemetryWarehouseRequest(
      new Request('https://example.com/append', {
        headers: {
          [TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER]: 'org_1',
        },
      }),
      env(),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
    expect(containersMock.getContainer).not.toHaveBeenCalled();
  });

  it('routes retention delete requests to the table namespace shard', async () => {
    const fetchImpl = vi.fn(async (_request: Request) => Response.json({ rowsAffected: 1 }));
    containersMock.getContainer.mockReturnValue({ fetch: fetchImpl });
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const body = {
      table: 'org_abc.spans',
      cutoffDate: '2026-01-01',
      maxFiles: 100,
    };
    const response = await handleTelemetryWarehouseRequest(
      jsonRequest('/retention/delete', body, 'org_wrong'),
      env(),
    );

    expect(response.status).toBe(200);
    expect(containersMock.getContainer).toHaveBeenCalledWith('warehouse-v1-54');
    const forwarded = fetchImpl.mock.calls[0]?.[0] as Request;
    expect(forwarded.url).toBe('http://container/retention/delete');
    expect(forwarded.headers.get(TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER)).toBe('org_abc');
    await expect(forwarded.json()).resolves.toEqual(body);
  });

  it('rejects non-qualified retention tables before creating a shard', async () => {
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const response = await handleTelemetryWarehouseRequest(
      jsonRequest('/retention/delete', {
        table: 'spans',
        cutoffDate: '2026-01-01',
        maxFiles: 100,
      }),
      env(),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'Telemetry warehouse mutation table must be a namespace-qualified Iceberg table',
    });
    expect(containersMock.getContainer).not.toHaveBeenCalled();
  });

  it('serves health checks as a shallow outer-worker check', async () => {
    const fetchImpl = vi.fn(async (_request: Request) => Response.json({ ok: true }));
    containersMock.getContainer.mockReturnValue({ fetch: fetchImpl });
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const response = await handleTelemetryWarehouseRequest(
      new Request('https://example.com/health'),
      env(),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(containersMock.getContainer).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects non-GET health checks without touching the container binding', async () => {
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const response = await handleTelemetryWarehouseRequest(
      new Request('https://example.com/health', { method: 'POST' }),
      env(),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
    expect(containersMock.getContainer).not.toHaveBeenCalled();
  });

  it('requires the container binding even for shallow health checks', async () => {
    const { handleTelemetryWarehouseRequest } = await import('./entry.js');

    const response = await handleTelemetryWarehouseRequest(
      new Request('https://example.com/health'),
      env({ PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_CONTAINER: undefined }),
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: 'Missing required binding: PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_CONTAINER',
    });
    expect(containersMock.getContainer).not.toHaveBeenCalled();
  });
});

function jsonRequest(pathname: string, body: unknown, organizationId?: string): Request {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (organizationId) headers.set(TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER, organizationId);
  return new Request(`https://example.com${pathname}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

function env(overrides: Partial<TelemetryWarehouseEnv> = {}): TelemetryWarehouseEnv {
  return {
    PROVON_BASIN_CATALOG_URI: 'https://catalog.example',
    PROVON_BASIN_CATALOG_WAREHOUSE: 'warehouse',
    PROVON_BASIN_CATALOG_TOKEN: 'token',
    PROVON_R2_OBJECT_REGION: 'auto',
    PROVON_R2_OBJECT_ENDPOINT: 'https://objects.example',
    PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MS: '250',
    PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MAX_ROWS: '4000',
    PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MAX_BYTES: '8388608',
    PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES: '256',
    PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_CONTAINER: {
      getByName: containersMock.getContainer,
    } as TelemetryWarehouseEnv['PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_CONTAINER'],
    ...overrides,
  } as TelemetryWarehouseEnv;
}
