import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import { makeSpan } from './otel.js';
import { SpanSpool } from './spool.js';

const directories: string[] = [];

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'provon-dsh-spool-'));
  directories.push(directory);
  return directory;
}

function span(): OTelSpan {
  return makeSpan({
    traceId: 'a'.repeat(32),
    spanId: 'b'.repeat(16),
    name: 'test',
    startMs: 1,
    endMs: 2,
    attributes: {},
    resourceAttributes: {},
  });
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('SpanSpool', () => {
  it('replays queued batches and removes them after delivery', async () => {
    const directory = await tempDirectory();
    const spool = new SpanSpool(directory);
    await spool.write([span()]);
    await spool.write([span()]);
    expect(await readdir(directory)).toHaveLength(2);

    let delivered = 0;
    await spool.drain(async () => {
      delivered += 1;
    });

    expect(delivered).toBe(2);
    expect(await readdir(directory)).toHaveLength(0);
  });

  it('keeps the queue when delivery still fails', async () => {
    const directory = await tempDirectory();
    const spool = new SpanSpool(directory);
    await spool.write([span()]);

    await spool.drain(async () => {
      throw new Error('offline');
    });

    expect(await readdir(directory)).toHaveLength(1);
  });

  it('drops a corrupt file instead of blocking the rest of the queue', async () => {
    const directory = await tempDirectory();
    await writeFile(path.join(directory, '000-broken.json'), '{"truncated":', 'utf8');
    await writeFile(path.join(directory, '001-good.json'), JSON.stringify([span()]), 'utf8');
    const spool = new SpanSpool(directory);

    let delivered = 0;
    await spool.drain(async () => {
      delivered += 1;
    });

    expect(delivered).toBe(1);
    expect(await readdir(directory)).toHaveLength(0);
  });
});
