import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  createWorkerTargets,
  workerConfigTargets,
  workerValidationTargets,
} from './validation-targets.js';

describe('release graph Worker targets', () => {
  it('covers every deployable Worker config and preserves graph budgets', () => {
    const g = JSON.parse(
      readFileSync(new URL('../../release/graph.json', import.meta.url), 'utf8'),
    );
    const components = g.components.filter((c: { kind: string }) =>
      ['worker', 'container-backing-warehouse'].includes(c.kind),
    );
    expect(workerConfigTargets.map((c) => c.name)).toEqual(
      components.map((c: { id: string }) => c.id),
    );
    for (const target of workerValidationTargets) {
      const c = components.find((c: { id: string }) => c.id === target.name);
      expect(target.exampleConfig).toBe(c.configTemplate);
      expect(target.gzipKiB).toBe(c.validation.gzipKiB);
      expect(target.forbiddenInputs).toEqual(c.validation.forbiddenInputs);
    }
  });
  it('derives added Workers and changed config paths without a second membership list', () => {
    const result = createWorkerTargets([
      {
        id: 'new-worker',
        kind: 'worker',
        configTemplate: 'deployment/new.example.toml',
        validation: { gzipKiB: 123 },
      },
      { id: 'pages', kind: 'pages', configTemplate: 'pages/wrangler.toml' },
      {
        id: 'warehouse',
        kind: 'container-backing-warehouse',
        configTemplate: 'deployment/warehouse.example.toml',
      },
    ]);
    expect(result.configs.map((c) => c.name)).toEqual(['new-worker', 'warehouse']);
    expect(result.validation).toEqual([
      {
        name: 'new-worker',
        exampleConfig: 'deployment/new.example.toml',
        localConfig: 'deployment/new.toml',
        gzipKiB: 123,
      },
    ]);
  });
  it('fails on missing budget, config or duplicate Worker instead of silently skipping', () => {
    expect(() =>
      createWorkerTargets([{ id: 'new', kind: 'worker', configTemplate: 'new.example.toml' }]),
    ).toThrow('positive gzip budget');
    expect(() => createWorkerTargets([{ id: 'new', kind: 'worker' }])).toThrow('example config');
    const c = {
      id: 'same',
      kind: 'worker',
      configTemplate: 'same.example.toml',
      validation: { gzipKiB: 1 },
    };
    expect(() => createWorkerTargets([c, c])).toThrow('Duplicate');
  });
});
