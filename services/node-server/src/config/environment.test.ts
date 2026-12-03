import { describe, expect, it } from 'vitest';
import { loadServerConfig } from './environment.js';

describe('loadServerConfig', () => {
  it('has no managed provider without a project snapshot', () => {
    expect(loadServerConfig({}).managedProvider).toBeUndefined();
  });

  it('has no guardrail pseudonymization key by default', () => {
    expect(loadServerConfig({}).guardrailPseudonymizationKey).toBeUndefined();
  });

  it('loads the guardrail pseudonymization key with the default version id', () => {
    const config = loadServerConfig({ PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY: 'deployment-secret' });
    expect(config.guardrailPseudonymizationKey).toEqual({
      id: '1',
      secret: 'deployment-secret',
    });
  });

  it('accepts an explicit key version id and rejects malformed ids', () => {
    const config = loadServerConfig({
      PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY: 'deployment-secret',
      PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY_ID: 'v2',
    });
    expect(config.guardrailPseudonymizationKey?.id).toBe('v2');

    expect(() =>
      loadServerConfig({
        PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY: 'deployment-secret',
        PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY_ID: 'VERSION-9',
      }),
    ).toThrow('PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY_ID');
  });
  it('defaults the HTTP port to 3000', () => {
    const config = loadServerConfig({});

    expect(config.http.port).toBe(3000);
  });

  it('uses separate local databases for metadata and metering by default', () => {
    const config = loadServerConfig({});

    expect(config.metaDb.url).toBe('file:.provon/data/meta.db');
    expect(config.meteringDb.url).toBe('file:.provon/data/metering.db');
    expect(config.telemetryBackend).toMatchObject({
      kind: 'duckdb',
      localPath: '.provon/data/telemetry.duckdb',
    });
    expect(config.blobStorage.filesystemPath).toBe('.provon/blobs');
  });

  it('parses Node schedule interval variables when valid', () => {
    const config = loadServerConfig({
      PROVON_OTLP_WORKER_INTERVAL_MS: '1234',
      PROVON_OTLP_CLEANUP_INTERVAL_MS: '2000',
      PROVON_OTLP_CLEANUP_OLDER_THAN_MS: '999',
      PROVON_DATA_RETENTION_INTERVAL_MS: '3600000',
    });

    expect(config.otlp.workerIntervalMs).toBe(1234);
    expect(config.otlp.cleanupIntervalMs).toBe(2000);
    expect(config.otlp.cleanupOlderThanMs).toBe(999);
    expect(config.dataRetention.intervalMs).toBe(3600000);
  });

  it('defaults replay admission to 90 days and allows a shorter window', () => {
    expect(loadServerConfig({}).metering.usageReplayWindowMs).toBe(90 * 24 * 60 * 60 * 1000);
    expect(
      loadServerConfig({ PROVON_USAGE_REPLAY_WINDOW_MS: '43200000' }).metering.usageReplayWindowMs,
    ).toBe(43_200_000);
    expect(loadServerConfig({}).metering.maintenanceIntervalMs).toBe(60_000);
    expect(() =>
      loadServerConfig({ PROVON_USAGE_REPLAY_WINDOW_MS: String(91 * 24 * 60 * 60 * 1000) }),
    ).toThrow('cannot exceed 90 days');
  });

  it('rejects invalid Node schedule interval variables', () => {
    expect(() => loadServerConfig({ PROVON_OTLP_WORKER_INTERVAL_MS: '-1' })).toThrow(
      'PROVON_OTLP_WORKER_INTERVAL_MS: must be a non-negative integer',
    );
    expect(() => loadServerConfig({ PROVON_DATA_RETENTION_INTERVAL_MS: '-5' })).toThrow(
      'PROVON_DATA_RETENTION_INTERVAL_MS: must be a non-negative integer',
    );
  });

  it('exposes no runtime seed', () => {
    expect('seed' in loadServerConfig({})).toBe(false);
  });

  it('keeps explicit runtime storage configuration authoritative', () => {
    const config = loadServerConfig({
      PROVON_META_DB_URL: 'libsql:/tmp/provon/meta.db',
      PROVON_METERING_DB_URL: 'libsql:/tmp/provon/metering.db',
      PROVON_TELEMETRY_DB_URL: 'duckdb:/tmp/provon/telemetry.duckdb',
      PROVON_BLOBS_DIR: '/tmp/provon/blobs',
    });

    expect(config.metaDb.url).toBe('file:/tmp/provon/meta.db');
    expect(config.meteringDb.url).toBe('file:/tmp/provon/metering.db');
    expect(config.telemetryBackend).toMatchObject({
      kind: 'duckdb',
      localPath: '/tmp/provon/telemetry.duckdb',
    });
    expect(config.blobStorage.filesystemPath).toBe('/tmp/provon/blobs');
  });

  it('rejects sharing one physical database between metadata and metering', () => {
    expect(() =>
      loadServerConfig({
        PROVON_META_DB_URL: 'libsql:/tmp/provon/shared.db',
        PROVON_METERING_DB_URL: 'file:/tmp/provon/shared.db',
      }),
    ).toThrow('PROVON_META_DB_URL, PROVON_METERING_DB_URL must each use a different database');
  });

  it('leaves telemetry read connections unset unless configured', () => {
    expect(loadServerConfig({}).telemetryReadConnections).toBeUndefined();
    expect(
      loadServerConfig({ PROVON_TELEMETRY_READ_CONNECTIONS: '2' }).telemetryReadConnections,
    ).toBe(2);
  });

  it('rejects pointing the jobs database at the metadata database', () => {
    expect(() =>
      loadServerConfig({
        PROVON_META_DB_URL: 'libsql:/tmp/provon/shared.db',
        PROVON_JOBS_DB_URL: 'file:/tmp/provon/shared.db',
      }),
    ).toThrow('PROVON_META_DB_URL, PROVON_JOBS_DB_URL must each use a different database');
  });

  it('defaults each runtime database to its own file', () => {
    const config = loadServerConfig({});
    expect([
      config.metaDb.url,
      config.meteringDb.url,
      config.jobsDb.url,
      config.gatewayDb.url,
    ]).toEqual([
      'file:.provon/data/meta.db',
      'file:.provon/data/metering.db',
      'file:.provon/data/jobs.db',
      'file:.provon/data/gateway.db',
    ]);
  });
});
