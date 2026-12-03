import { describe, expect, it, vi } from 'vitest';
import { TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER } from '@provon/telemetry-store/warehouse';
import { telemetryOrgNamespace } from '@provon/telemetry-store/schema/org-tables';
import { createWorkerTelemetryWarehouseExecutor } from './executor.js';

describe('Worker telemetry warehouse executor', () => {
  it('posts append batches to the configured warehouse executor', async () => {
    const fetchImpl = vi.fn(
      async (_request: Request) =>
        new Response(JSON.stringify({ rowsAppended: 1 }), { status: 200 }),
    );
    const onAppendCommitted = vi.fn(async () => undefined);
    const executor = createWorkerTelemetryWarehouseExecutor(
      {
        PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: {
          fetch: fetchImpl,
        },
      },
      { onAppendCommitted },
    );

    const appendRequest = {
      organizationId: 'org_1',
      rows: {
        spans: [{ project_id: 'project_1', id: 'span_1', raw_span_json: '{}' }],
      },
      sources: [
        {
          jobId: 'job_1',
          idempotencyKey: 'project_1:traces:sha_1',
          firstRecordIndex: 0,
          recordCount: 1,
        },
      ],
    };
    const result = await executor!.appendRows(appendRequest);

    expect(result).toEqual({ rowsAppended: 1 });
    expect(onAppendCommitted).toHaveBeenCalledWith(appendRequest, { rowsAppended: 1 });
    const request = fetchImpl.mock.calls[0]?.[0] as Request;
    expect(request.url).toBe('https://provon-telemetry-warehouse/append');
    expect(request.headers.get(TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER)).toBe('org_1');
    await expect(request.json()).resolves.toEqual({
      organizationId: 'org_1',
      rows: {
        spans: [{ project_id: 'project_1', id: 'span_1', raw_span_json: '{}' }],
      },
      sources: [
        {
          jobId: 'job_1',
          idempotencyKey: 'project_1:traces:sha_1',
          firstRecordIndex: 0,
          recordCount: 1,
        },
      ],
    });
  });

  it('forwards usageFacts append rows unchanged', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ rowsAppended: 2 }), { status: 200 }),
    );
    const executor = createWorkerTelemetryWarehouseExecutor({
      PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: { fetch: fetchImpl },
    });

    await executor!.appendRows({
      organizationId: 'org_1',
      rows: {
        usageFacts: [
          {
            id: 'mtus1',
            organization_id: 'org_1',
            project_id: 'p',
            meter: 'model_tokens',
            metered_object_id: 's1',
            units: 1,
            requested_model: 'auto',
            resolved_model: 'deepseek/deepseek-chat',
            input_tokens: null,
            cache_read_input_tokens: null,
            cache_creation_input_tokens: null,
            output_tokens: null,
            reasoning_output_tokens: null,
            occurred_at: 1,
            recorded_at: 2,
          },
        ],
      },
    });

    const request = fetchImpl.mock.calls[0]?.[0] as Request;
    const body = (await request.json()) as { rows: { usageFacts?: unknown } };
    expect(body.rows.usageFacts).toHaveLength(1);
    expect(body.rows.usageFacts).toEqual([
      expect.objectContaining({
        metered_object_id: 's1',
        recorded_at: 2,
        requested_model: 'auto',
        resolved_model: 'deepseek/deepseek-chat',
      }),
    ]);
  });

  it('normalizes non-legal organization ids in both routed header and append payload, while keeping the provenance request raw', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ rowsAppended: 1 }), { status: 200 }),
    );
    const onAppendCommitted = vi.fn(async () => undefined);
    const executor = createWorkerTelemetryWarehouseExecutor(
      {
        PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: { fetch: fetchImpl },
      },
      { onAppendCommitted },
    );

    const rawOrganizationId = 'qa-ds-org-b1349155';
    const normalized = telemetryOrgNamespace(rawOrganizationId);
    expect(normalized).not.toBe(rawOrganizationId);

    await executor!.appendRows({ organizationId: rawOrganizationId, rows: { spans: [{}] } });

    const request = fetchImpl.mock.calls[0]?.[0] as Request;
    expect(request.headers.get(TELEMETRY_WAREHOUSE_ORGANIZATION_ID_HEADER)).toBe(normalized);
    await expect(request.json()).resolves.toMatchObject({ organizationId: normalized });
    // Provenance callback continues to receive the original raw request.
    expect(onAppendCommitted).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: rawOrganizationId }),
      { rowsAppended: 1 },
    );
  });

  it('posts structured retention deletes to the configured warehouse executor', async () => {
    const fetchImpl = vi.fn(
      async (_request: Request) =>
        new Response(
          JSON.stringify({
            rowsAffected: 3,
            maintenance: {
              icebergDataFilesDeleted: 1,
              icebergRowsDeleted: 3,
              icebergManifestFilesWritten: 2,
              icebergSnapshotsCommitted: 1,
              icebergFileDeleteLimitReached: 0,
            },
          }),
          { status: 200 },
        ),
    );
    const executor = createWorkerTelemetryWarehouseExecutor({
      PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: {
        fetch: fetchImpl,
      },
    });

    const result = await executor!.executeRetentionDelete!({
      table: 'org_abc.spans',
      cutoffDate: '2026-01-01',
      maxFiles: 100,
    });

    expect(result).toEqual({
      rowsAffected: 3,
      maintenance: {
        icebergDataFilesDeleted: 1,
        icebergRowsDeleted: 3,
        icebergManifestFilesWritten: 2,
        icebergSnapshotsCommitted: 1,
        icebergFileDeleteLimitReached: 0,
      },
    });
    const request = fetchImpl.mock.calls[0]?.[0] as Request;
    expect(request.url).toBe('https://provon-telemetry-warehouse/retention/delete');
    await expect(request.json()).resolves.toEqual({
      table: 'org_abc.spans',
      cutoffDate: '2026-01-01',
      maxFiles: 100,
    });
  });

  it('retries one transient executor failure before surfacing the error', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response('warehouse io timeout', { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ rowsAppended: 1 }), { status: 200 }));
    const onAppendCommitted = vi.fn(async () => undefined);
    const executor = createWorkerTelemetryWarehouseExecutor(
      { PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: { fetch: fetchImpl } },
      { onAppendCommitted },
    );

    await expect(
      executor!.appendRows({ organizationId: 'org_1', rows: { spans: [{}] } }),
    ).resolves.toEqual({ rowsAppended: 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(onAppendCommitted).toHaveBeenCalledTimes(1);
  });

  it('does not retry a non-transient executor rejection', async () => {
    const fetchImpl = vi.fn(async () => new Response('invalid namespace', { status: 400 }));
    const executor = createWorkerTelemetryWarehouseExecutor({
      PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: { fetch: fetchImpl },
    });

    await expect(
      executor!.appendRows({ organizationId: 'org_1', rows: { spans: [{}] } }),
    ).rejects.toThrow(/Telemetry warehouse append failed: 400/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not retry a failed append that already exhausted a slow attempt', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(10_000);
    const fetchImpl = vi.fn(async () => new Response('warehouse io timeout', { status: 500 }));
    const executor = createWorkerTelemetryWarehouseExecutor({
      PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: { fetch: fetchImpl },
    });
    try {
      await expect(
        executor!.appendRows({ organizationId: 'org_1', rows: { spans: [{}] } }),
      ).rejects.toThrow(/Telemetry warehouse append failed: 500/);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });

  it('returns undefined until a warehouse executor binding is configured', () => {
    expect(createWorkerTelemetryWarehouseExecutor({})).toBeUndefined();
  });

  it('streams and truncates oversized warehouse error bodies', async () => {
    let cancelled = false;
    const fetchImpl = vi.fn(async () => {
      let chunk = 0;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            chunk += 1;
            controller.enqueue(new TextEncoder().encode(String(chunk).repeat(3_000)));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 503 },
      );
    });
    const executor = createWorkerTelemetryWarehouseExecutor({
      PROVON_TELEMETRY_WAREHOUSE_EXECUTOR: { fetch: fetchImpl },
    });

    await expect(
      executor!.appendRows({ organizationId: 'org_1', rows: { spans: [{}] } }),
    ).rejects.toThrow(/\.\.\. \[truncated\]$/);
    expect(cancelled).toBe(true);
  });
});
