import { describe, expect, it } from 'vitest';
import { publishTargets, type PublishResult } from './publish.js';

describe('publishTargets', () => {
  it('publishes pinned worker and Pages inputs, never builds or initializes data', () => {
    const calls: string[][] = [];
    const records: PublishResult[][] = [];
    publishTargets(
      '/checkout',
      [
        { id: 'api', kind: 'worker', name: 'provon-api', config: '/checkout/api.toml' },
        { id: 'pages', kind: 'pages', name: 'provon-app', config: '/checkout/pages.toml' },
      ],
      (argv) => calls.push(argv),
      (r) => records.push(r),
    );
    expect(calls[0]).toContain('--no-bundle');
    expect(calls[0]).toContain('--minify=false');
    expect(calls[1]).toContain('--cwd');
    expect(records[0]).toHaveLength(2);
    expect(calls.flat().some((x) => ['build', 'migrations', 'create', 'secret'].includes(x))).toBe(
      false,
    );
  });

  it('records a skipped Demo seed without skipping the Pages upload', () => {
    const calls: string[][] = [];
    const records: PublishResult[][] = [];
    const results = publishTargets(
      '/checkout',
      [
        { id: 'api', kind: 'worker', name: 'provon-demo-api', config: '/checkout/api.toml' },
        { id: 'pages', kind: 'pages', name: 'provon-demo-app', config: '/checkout/pages.toml' },
      ],
      (argv) => calls.push(argv),
      (recorded) => records.push([...recorded]),
      () => {},
      (target, recorded) => {
        if (target.id === 'api') recorded.push({ id: 'demo-seed-identity', status: 'skipped' });
      },
    );
    expect(calls).toHaveLength(2);
    expect(results).toEqual([
      { id: 'api', status: 'published' },
      { id: 'demo-seed-identity', status: 'skipped' },
      { id: 'pages', status: 'published' },
    ]);
    expect(records).toEqual([results]);
  });

  it('failed worker stops subsequent publishes and records partial completion', () => {
    const calls: string[][] = [];
    const records: PublishResult[][] = [];
    expect(() =>
      publishTargets(
        '/checkout',
        [
          { id: 'a', kind: 'worker', config: 'a' },
          { id: 'b', kind: 'worker', config: 'b' },
          { id: 'c', kind: 'worker', config: 'c' },
        ],
        (argv) => {
          calls.push(argv);
          if (calls.length === 2) throw new Error('upstream failed');
        },
        (r) => records.push(r),
      ),
    ).toThrow(/upstream/);
    expect(calls).toHaveLength(2);
    expect(records[0]!.map((x) => x.status)).toEqual(['published', 'failed']);
  });
});
