import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyLocalDevelopmentEnvironment,
  normalizeLocalDevelopmentEnvironment,
} from './local-environment.js';

describe('local development environment', () => {
  it('loads env files without overriding the caller and normalizes repository-relative paths', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-local-env-'));
    const envFile = join(directory, '.env.local');
    await writeFile(
      envFile,
      [
        'PROVON_META_DB_URL=libsql:.provon/data/meta.db',
        'PROVON_TELEMETRY_DB_URL="duckdb:.provon/data/telemetry.duckdb"',
        'PROVON_BLOBS_DIR=.provon/blobs',
        'PROVON_HTTP_PORT=3000',
      ].join('\n'),
      'utf8',
    );

    try {
      const env = applyLocalDevelopmentEnvironment(directory, {
        PROVON_HTTP_PORT: '4000',
      });
      expect(env.NODE_ENV).toBe('development');
      expect(env.PROVON_HTTP_PORT).toBe('4000');
      expect(env.PROVON_META_DB_URL).toBe(`libsql:${join(directory, '.provon/data/meta.db')}`);
      expect(env.PROVON_TELEMETRY_DB_URL).toBe(
        `duckdb:${join(directory, '.provon/data/telemetry.duckdb')}`,
      );
      expect(env.PROVON_BLOBS_DIR).toBe(join(directory, '.provon/blobs'));
      await expect(readFile(envFile, 'utf8')).resolves.toContain('PROVON_HTTP_PORT=3000');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('normalizes all file-backed runtime databases', () => {
    expect(
      normalizeLocalDevelopmentEnvironment('/repo', {
        PROVON_JOBS_DB_URL: 'libsql:data/jobs.db',
        PROVON_GATEWAY_DB_URL: 'libsql:data/gateway.db',
      }),
    ).toMatchObject({
      PROVON_JOBS_DB_URL: 'libsql:/repo/data/jobs.db',
      PROVON_GATEWAY_DB_URL: 'libsql:/repo/data/gateway.db',
    });
  });
});
