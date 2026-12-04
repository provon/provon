import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SpanExporter } from './exporter.js';
import { makeSpan } from './otel.js';
import { SpanSpool } from './spool.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('SpanExporter', () => {
  it('spools a failed batch and drains it on the next attempt', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'provon-dsh-exporter-'));
    directories.push(directory);
    const spool = new SpanSpool(directory);
    let attempts = 0;
    const exporter = new SpanExporter(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('offline');
    }, spool);

    exporter.push([
      makeSpan({
        traceId: 'a'.repeat(32),
        spanId: 'b'.repeat(16),
        name: 'test',
        startMs: 1,
        endMs: 2,
        attributes: {},
        resourceAttributes: {},
      }),
    ]);
    await exporter.flush();
    expect(attempts).toBe(1);
    expect(await readdir(directory)).toHaveLength(1);

    await exporter.drainSpool();
    expect(attempts).toBe(2);
    expect(await readdir(directory)).toHaveLength(0);
  });

  it('splits a large turn into bounded upload batches', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'provon-dsh-exporter-'));
    directories.push(directory);
    const batches: number[] = [];
    const exporter = new SpanExporter(async (spans) => {
      batches.push(spans.length);
    }, new SpanSpool(directory));

    exporter.push(
      Array.from({ length: 150 }, (_, index) =>
        makeSpan({
          traceId: 'a'.repeat(32),
          spanId: index.toString(16).padStart(16, '0'),
          name: 'test',
          startMs: 1,
          endMs: 2,
          attributes: {},
          resourceAttributes: {},
        }),
      ),
    );
    await exporter.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(batches).toEqual([64, 64, 22]);
  });
});
