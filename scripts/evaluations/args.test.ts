import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { repositoryRoot } from '../tooling/repository.js';

function readArgs(argv: string[] = [], overrides: Record<string, string> = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('PROVON_ATD_') || key.startsWith('PROVON_TRAIL_')) delete env[key];
  }
  Object.assign(env, overrides);
  const probe = `process.argv = ['node', 'args-probe', ...${JSON.stringify(argv)}];
const { args } = await import('./scripts/evaluations/args.ts');
console.log(JSON.stringify({ atdBenchDir: args.atdBenchDir, datasetDir: args.datasetDir }));`;
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', probe],
    { cwd: repositoryRoot, encoding: 'utf8', env },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout) as { atdBenchDir: string; datasetDir: string };
}

describe('benchmark checkout arguments', () => {
  it('defaults to the sibling ATD-bench checkout and its dataset', () => {
    const checkout = resolve(repositoryRoot, '..', 'ATD-bench');
    expect(readArgs()).toEqual({ atdBenchDir: checkout, datasetDir: resolve(checkout, 'data/v1') });
  });

  it('uses PROVON_ATD_BENCH_DIR for an explicit checkout', () => {
    const checkout = resolve(repositoryRoot, 'build/atd checkout');
    expect(readArgs([], { PROVON_ATD_BENCH_DIR: checkout })).toEqual({
      atdBenchDir: checkout,
      datasetDir: resolve(checkout, 'data/v1'),
    });
  });

  it('lets --atd-bench-dir override the environment', () => {
    const checkout = resolve(repositoryRoot, 'build/cli atd checkout');
    const result = readArgs(['--atd-bench-dir', checkout], {
      PROVON_ATD_BENCH_DIR: resolve(repositoryRoot, 'build/env-atd-checkout'),
    });
    expect(result).toEqual({ atdBenchDir: checkout, datasetDir: resolve(checkout, 'data/v1') });
  });
});
