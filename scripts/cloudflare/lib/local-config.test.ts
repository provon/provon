import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify, type TomlTable } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { materializeWorkerConfigs } from './local-config.js';

describe('materializeWorkerConfigs', () => {
  it.each(['provon-demo-', 'provon-', 'custom-'])(
    'preserves %s Worker and resource names',
    (prefix) => {
      const directory = mkdtempSync(join(tmpdir(), 'provon-worker-config-'));
      const config: TomlTable = {
        name: `${prefix}api`,
        services: [{ binding: 'PROVON_GATEWAY_RUNTIME', service: `${prefix}gateway` }],
        durable_objects: { bindings: [{ name: 'STATE', script_name: `${prefix}diagnostics` }] },
        d1_databases: [{ binding: 'DB', database_name: `${prefix}meta`, database_id: 'test-id' }],
        r2_buckets: [{ binding: 'BLOBS', bucket_name: `${prefix}blobs` }],
        queues: { producers: [{ binding: 'INGEST', queue: `${prefix}ingest` }] },
        vars: { EXISTING: 'keep', OVERRIDE: 'old' },
      };
      const source = stringify(config);
      const sourcePath = join(directory, 'wrangler.api.example.toml');
      writeFileSync(sourcePath, source);
      try {
        const result = materializeWorkerConfigs({
          repoRoot: directory,
          configs: ['wrangler.api.example.toml'],
          vars: new Map([['OVERRIDE', 'new']]),
          tag: 'unit',
          transform(parsed) {
            parsed.compatibility_date = '2026-08-08';
          },
        });
        expect(result.paths).toEqual([join(directory, 'wrangler.unit.api.example.toml')]);
        expect(parse(readFileSync(result.paths[0]!, 'utf8'))).toEqual({
          ...config,
          vars: { EXISTING: 'keep', OVERRIDE: 'new' },
          compatibility_date: '2026-08-08',
        });
        expect(readFileSync(sourcePath, 'utf8')).toBe(source);
        result.cleanup();
        result.cleanup();
        expect(existsSync(result.paths[0]!)).toBe(false);
        expect(readFileSync(sourcePath, 'utf8')).toBe(source);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  it('cleans generated configs when a later config fails to parse', () => {
    const directory = mkdtempSync(join(tmpdir(), 'provon-worker-config-'));
    writeFileSync(join(directory, 'wrangler.api.example.toml'), 'name = "custom-api"\n');
    writeFileSync(join(directory, 'wrangler.invalid.example.toml'), 'name = [');
    try {
      expect(() =>
        materializeWorkerConfigs({
          repoRoot: directory,
          configs: ['wrangler.api.example.toml', 'wrangler.invalid.example.toml'],
          tag: 'unit',
        }),
      ).toThrow();
      expect(readdirSync(directory).sort()).toEqual([
        'wrangler.api.example.toml',
        'wrangler.invalid.example.toml',
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
