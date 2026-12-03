import { describe, expect, it, vi } from 'vitest';
import { createWorkerBasinTelemetryUsageQueryService } from './usage-query-factory.js';
import type { BasinSqlTelemetryConfig } from '../../config/worker-config.js';

const config: BasinSqlTelemetryConfig = {
  kind: 'cloudflare-basin-sql',
  accountId: 'account_1',
  bucketName: 'telemetry',
  namespace: 'default',
  apiToken: 'token',
  spansTable: 'spans',
  logsTable: 'logs',
  metricsTable: 'metrics',
};

function countResponse(count: number) {
  return new Response(JSON.stringify({ success: true, result: { rows: [{ count }] } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('WorkerBasinTelemetryUsageQueryService', () => {
  it('converts real non-zero R2 counts into neutral telemetry usage facts', async () => {
    const fetchImpl = vi.fn(async (_input, init) => {
      const sql = String(init?.body ?? '');
      if (/metrics/i.test(sql)) return countResponse(4);
      if (/logs/i.test(sql)) return countResponse(3);
      return countResponse(2);
    });
    const service = createWorkerBasinTelemetryUsageQueryService(config, fetchImpl);

    const summary = await service.getTelemetryUsage({
      organizationId: 'org_1',
      projectIds: ['project_1'],
      start: new Date(0),
      end: new Date(10),
    });

    expect(summary).toMatchObject({
      spans: 2,
      logs: 3,
      metrics: 4,
      dataEvents: 9,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('treats a missing source table as empty facts instead of failing the usage query', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: 'tables org_1.spans, org_1.logs, org_1.metrics does not exist',
          }),
          {
            status: 404,
            headers: { 'content-type': 'application/json' },
          },
        ),
    );
    const service = createWorkerBasinTelemetryUsageQueryService(config, fetchImpl);

    const summary = await service.getTelemetryUsage({
      organizationId: 'org_1',
      projectIds: ['project_1'],
      start: new Date(0),
      end: new Date(10),
    });

    expect(summary).toMatchObject({
      spans: 0,
      logs: 0,
      metrics: 0,
      dataEvents: 0,
    });
  });
});
