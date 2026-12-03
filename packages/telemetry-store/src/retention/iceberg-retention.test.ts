import { describe, expect, it } from 'vitest';
import type { DataRetentionOrganization } from '@provon/observability/data-retention';
import { telemetryOrgTables } from '../schema/org-tables.js';
import {
  runCloudflareBasinCatalogOrganizationDataRetention,
  type IcebergRetentionDeleteRequest,
  type IcebergRetentionExecutor,
} from './iceberg-retention.js';

describe('runIcebergOrganizationDataRetention', () => {
  it('runs Cloudflare Basin Catalog retention once per organization namespace', async () => {
    const requests: IcebergRetentionDeleteRequest[] = [];
    const executor: IcebergRetentionExecutor = {
      async executeRetentionDelete(request) {
        requests.push(request);
        if (request.table === 'org_alpha.spans') {
          return { rowsAffected: 3 };
        }
        if (request.table === 'org_alpha.logs' || request.table === 'org_alpha.metrics') {
          return { rowsAffected: 0 };
        }
        return { rowsAffected: 100 };
      },
    };
    const organization = retentionOrganization('org_alpha', 1_700_000_000_000);

    const result = await runCloudflareBasinCatalogOrganizationDataRetention([organization], {
      executor,
      telemetryBackend: {
        kind: 'cloudflare-basin-sql',
        accountId: 'account_1',
        bucketName: 'bucket_1',
        namespace: 'provon',
        apiToken: 'secret',
        spansTable: 'spans',
        logsTable: 'logs',
        metricsTable: 'metrics',
      },
    });

    const tables = telemetryOrgTables(organization.organizationId);
    expect(tables.namespace).toBe('org_alpha');
    expect(tables.spansTable).toBe('org_alpha.spans');
    expect(result).toMatchObject({
      projectsProcessed: 0,
      organizationsProcessed: 1,
      rowsDeleted: expect.objectContaining({ spans: 3, logs: 0, metrics: 0 }),
    });
    expect(requests.map((request) => request.table)).toEqual(
      expect.arrayContaining([tables.spansTable, tables.traceSummariesTable]),
    );
    expect(requests).toHaveLength(4);
    expect(requests.every((request) => request.cutoffDate === '2023-11-14')).toBe(true);
    expect(requests.every((request) => request.maxFiles === 128)).toBe(true);
  });

  it('passes file delete limits and aggregates Iceberg maintenance stats', async () => {
    const requests: unknown[] = [];
    const executor: IcebergRetentionExecutor = {
      async executeRetentionDelete(request) {
        requests.push(request);
        return {
          rowsAffected: 4,
          maintenance: {
            icebergDataFilesDeleted: 2,
            icebergRowsDeleted: 4,
            icebergManifestFilesWritten: 2,
            icebergSnapshotsCommitted: 1,
            icebergFileDeleteLimitReached: 1,
          },
        };
      },
    };

    const result = await runCloudflareBasinCatalogOrganizationDataRetention(
      [retentionOrganization('org_alpha', 1_700_000_000_000)],
      {
        executor,
        telemetryBackend: {
          kind: 'cloudflare-basin-sql',
          accountId: 'account_1',
          bucketName: 'bucket_1',
          namespace: 'provon',
          apiToken: 'secret',
          spansTable: 'spans',
          logsTable: 'logs',
          metricsTable: 'metrics',
        },
        deleteMaxFiles: 17,
      },
    );

    expect(requests).toHaveLength(4);
    expect(requests).toMatchObject(
      Array.from({ length: 4 }, () => ({
        maxFiles: 17,
      })),
    );
    expect(result.maintenance).toEqual({
      icebergDataFilesDeleted: 8,
      icebergRowsDeleted: 16,
      icebergManifestFilesWritten: 8,
      icebergSnapshotsCommitted: 4,
      icebergFileDeleteLimitReached: 4,
    });
  });

  it('rejects unsafe Iceberg table identifiers', async () => {
    const executor: IcebergRetentionExecutor = {
      executeRetentionDelete: async () => ({ rowsAffected: 0 }),
    };

    await expect(
      runCloudflareBasinCatalogOrganizationDataRetention(
        [retentionOrganization('org_alpha', 1_700_000_000_000)],
        {
          executor,
          telemetryBackend: {
            kind: 'cloudflare-basin-sql',
            accountId: 'account_1',
            bucketName: 'bucket_1',
            namespace: 'provon',
            apiToken: 'secret',
            spansTable: 'spans; DROP TABLE spans',
            logsTable: 'logs',
            metricsTable: 'metrics',
          },
        },
      ),
    ).rejects.toThrow('Invalid Iceberg identifier');
  });
});

function retentionOrganization(
  organizationId: string,
  cutoffMs: number,
): DataRetentionOrganization {
  return {
    organizationId,
    retentionDays: 30,
    cutoffMs,
  };
}
